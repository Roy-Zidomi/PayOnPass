// Gives tests in another language a local chain with the market on it:
//
//   node packages/shared/testing/cli.ts <name> <verifier address>...
//
// The first line it prints describes the chain. After that every line on stdin is a call of a LocalMarket
// method, `{"method":"fundedJob","args":["0x..."]}`, and is answered with one line. Integers travel as strings
// with an "n" at the end. The chain is removed when stdin closes.
import { createInterface } from "node:readline";

import type { Address } from "../src/hex.ts";
import { startChain } from "./containers.ts";
import { LocalMarket } from "./market.ts";

const [name, ...verifiers] = process.argv.slice(2);
if (!name || verifiers.length === 0) throw new Error("usage: cli.ts <name> <verifier>...");

const print = (value: unknown) =>
  process.stdout.write(
    `${JSON.stringify(value, (_, part: unknown) => (typeof part === "bigint" ? `${part}n` : part))}\n`,
  );
const revive = (_: string, part: unknown): unknown =>
  typeof part === "string" && /^\d+n$/.test(part) ? BigInt(part.slice(0, -1)) : part;

const chain = await startChain({ name, verifiers: verifiers as Address[] });
try {
  const market = new LocalMarket(chain.rpcUrl, chain.deployment);
  print({ rpcUrl: chain.rpcUrl, deploymentFile: chain.deploymentFile });
  for await (const line of createInterface({ input: process.stdin })) {
    try {
      const { method, args } = JSON.parse(line, revive) as { method: string; args: unknown[] };
      const call = (market as unknown as Record<string, unknown>)[method];
      if (typeof call !== "function") throw new Error(`LocalMarket has no ${method}`);
      print({ result: (await (call.apply(market, args) as Promise<unknown>)) ?? null });
    } catch (error) {
      print({ error: error instanceof Error ? error.message : String(error) });
    }
  }
} finally {
  await chain.stop();
}
