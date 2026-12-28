import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";

// What https://sepolia.base.org did on 2026-12-28.
const REQUESTS_PER_SECOND = 25;
const LOG_RANGE = 200n;
const TOO_MANY = { code: -32007, message: "25/second request limit reached" };
const TOO_WIDE = { code: -32614, message: "eth_getLogs is limited to a 200 range" };

interface Call {
  id: number;
  method: string;
  params?: unknown[];
}

export interface PublicRpcOptions {
  /** How many blocks these are behind the newest one. On Base Sepolia about 400 and 5700. */
  safeBehind: number;
  finalizedBehind: number;
  latencyMs?: number;
}

export interface PublicRpc {
  url: string;
  /** Requests by the path they were sent to, so that services can be told apart. */
  seen: Map<string, { answered: number; refused: number }>;
  stop(): Promise<void>;
}

/** A local chain behind the limits of the public RPC of Base Sepolia. All clients share one budget. */
export async function startPublicRpc(
  rpcUrl: string,
  { safeBehind, finalizedBehind, latencyMs = 0 }: PublicRpcOptions,
): Promise<PublicRpc> {
  const seen: PublicRpc["seen"] = new Map();
  let second = 0;
  let used = 0;
  const hasBudget = () => {
    const now = Math.floor(Date.now() / 1000);
    if (now !== second) [second, used] = [now, 0];
    used += 1;
    return used <= REQUESTS_PER_SECOND;
  };

  const ask = async (body: unknown): Promise<unknown> => {
    const headers = { "content-type": "application/json" };
    const answer = await fetch(rpcUrl, { method: "POST", headers, body: JSON.stringify(body) });
    return answer.json();
  };
  /** Anvil has its own idea of these two blocks. */
  const withRealTags = async (calls: Call[]): Promise<Call[]> => {
    const behind = new Map<unknown, number>([
      ["safe", safeBehind],
      ["finalized", finalizedBehind],
    ]);
    if (!calls.some((call) => call.params?.some((param) => behind.has(param)))) return calls;
    const newest = (await ask({ jsonrpc: "2.0", id: 0, method: "eth_blockNumber" })) as {
      result: string;
    };
    const tagged = (param: unknown) => {
      const blocks = behind.get(param);
      if (blocks === undefined) return param;
      return `0x${Math.max(0, Number(newest.result) - blocks).toString(16)}`;
    };
    return calls.map((call) => ({ ...call, params: call.params?.map(tagged) ?? [] }));
  };

  const server = createServer((request, response) => {
    void (async () => {
      const body = JSON.parse(await text(request)) as Call | Call[];
      const calls = Array.isArray(body) ? body : [body];
      const refusals = new Map(calls.map((call) => [call.id, hasBudget() ? null : TOO_MANY]));
      const count = seen.get(request.url ?? "") ?? { answered: 0, refused: 0 };
      seen.set(request.url ?? "", count);
      for (const refusal of refusals.values()) count[refusal ? "refused" : "answered"] += 1;
      for (const call of calls) if (isTooWide(call)) refusals.set(call.id, TOO_WIDE);
      await sleep(latencyMs);

      const reply = (status: number, answer: unknown) =>
        response
          .writeHead(status, { "content-type": "application/json" })
          .end(JSON.stringify(answer));
      if (calls.every((call) => refusals.get(call.id) === TOO_MANY)) {
        reply(429, TOO_MANY);
        return;
      }
      const accepted = calls.filter((call) => !refusals.get(call.id));
      const answers = accepted.length > 0 ? await ask(await withRealTags(accepted)) : [];
      const refused = calls
        .filter((call) => refusals.get(call.id))
        .map((call) => ({ jsonrpc: "2.0", id: call.id, error: refusals.get(call.id) }));
      const all = [...(answers as unknown[]), ...refused];
      if (Array.isArray(body)) reply(200, all);
      else reply(refused.length > 0 ? 413 : 200, all[0]);
    })().catch((error: unknown) => {
      response.writeHead(502).end(String(error));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    seen,
    stop: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}

function isTooWide({ method, params }: Call): boolean {
  if (method !== "eth_getLogs") return false;
  const { fromBlock, toBlock } = params?.[0] as { fromBlock: string; toBlock: string };
  return BigInt(toBlock) - BigInt(fromBlock) > LOG_RANGE;
}
