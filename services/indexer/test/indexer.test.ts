import { agenticCommerceAbi } from "@payonpass/shared";
import { connectDatabase, type Database, migrate } from "@payonpass/shared/db";
import { type ChainClient, connectChain, createLogger } from "@payonpass/shared/node";
import {
  LOCAL_ACCOUNTS,
  type LocalChain,
  type LocalDatabase,
  LocalMarket,
  startChain,
  startDatabase,
  startPublicRpc,
} from "@payonpass/shared/testing";
import { encodeFunctionData, keccak256, toHex, zeroAddress } from "viem";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { Indexer } from "../src/indexer.ts";

const specHash = keccak256(toHex("a task"));
const patchHash = keccak256(toHex("a patch"));
const resultHash = keccak256(toHex("a result"));

let chain: LocalChain;
let database: LocalDatabase;
let sql: Database;
let client: ChainClient;
let market: LocalMarket;
let indexer: Indexer;
const log = createLogger("indexer-test");
log.level = "silent";

beforeAll(async () => {
  [chain, database] = await Promise.all([
    startChain({ name: "test-indexer", verifiers: [LOCAL_ACCOUNTS.verifier] }),
    startDatabase({ name: "test-indexer" }),
  ]);
  sql = connectDatabase(database.url);
  await migrate(sql);
  client = await connectChain(chain.rpcUrl, chain.deployment);
  market = new LocalMarket(chain.rpcUrl, chain.deployment);
}, 90_000);

afterAll(async () => {
  await sql.end();
  await Promise.all([chain.stop(), database.stop()]);
});

beforeEach(async () => {
  indexer = new Indexer({ sql, client, deployment: chain.deployment, log });
  await indexer.reset();
});

const jobRow = async (jobId: bigint) => (await sql`select * from jobs where job_id = ${jobId}`)[0];

async function tables(): Promise<string> {
  const jobs = await sql`select * from jobs order by job_id`;
  const verdicts = await sql`select * from verdicts order by job_id, verifier`;
  return JSON.stringify([jobs, verdicts], (_, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
}

async function reorg(depth: number, transactions: [unknown, number][] = []): Promise<void> {
  await client.request({ method: "anvil_reorg", params: [depth, transactions] } as never);
}

describe("Indexer", () => {
  it("follows a job from funding to payment", async () => {
    const jobId = await market.fundedJob(specHash);
    await indexer.sync();
    expect(await jobRow(jobId)).toMatchObject({
      spec_hash: specHash,
      client: LOCAL_ACCOUNTS.client,
      provider: LOCAL_ACCOUNTS.agent,
      acp_state: "funded",
      budget: "50000000",
      prepaid: "500000",
      finality: "latest",
    });

    await market.submit(jobId, patchHash);
    await market.vote(jobId, "pass", resultHash);
    await market.finalize(jobId);
    await indexer.sync();
    expect(await jobRow(jobId)).toMatchObject({
      acp_state: "completed",
      court_state: "finalized",
      deliverable: patchHash,
      verdict: "pass",
      result_hash: resultHash,
      prepaid: "0",
    });
    const [vote] = await sql`select * from verdicts where job_id = ${jobId}`;
    expect(vote).toMatchObject({
      verifier: LOCAL_ACCOUNTS.verifier,
      verdict: "pass",
      paid: "500000",
    });
  });

  it("reports how certain the state of a job is", async () => {
    const jobId = await market.fundedJob(specHash);
    await indexer.sync();
    const seen = [(await jobRow(jobId))?.finality as string];
    for (let i = 0; i < 3; i++) {
      await market.test.mine({ blocks: 1 });
      await indexer.sync();
      seen.push((await jobRow(jobId))?.finality as string);
    }
    expect(seen).toEqual(["latest", "safe", "finalized", "finalized"]);
  });

  it("takes back what a reorg removed", async () => {
    const jobId = await market.createJob(specHash);
    await market.settleBlocks();
    const { offer, signature } = await market.makeOffer(jobId, specHash);
    await market.acceptOffer(offer, signature);
    await indexer.sync();
    expect((await jobRow(jobId))?.provider).toBe(LOCAL_ACCOUNTS.agent);

    // setProvider and setBudget are in the last two blocks. Both disappear.
    await reorg(2);
    await indexer.sync();
    expect(await jobRow(jobId)).toMatchObject({ acp_state: "open", provider: null, budget: "0" });
    const gone = await sql`
      select name from chain_events where job_id = ${jobId} and not canonical order by name`;
    expect(gone.map((row) => String(row.name))).toEqual([
      "BudgetSet",
      "OfferAccepted",
      "ProviderSet",
    ]);
  });

  it("removes a job whose creation disappeared, and accepts another one under its number", async () => {
    await market.settleBlocks();
    const first = await market.createJob(specHash);
    await indexer.sync();
    expect((await jobRow(first))?.spec_hash).toBe(specHash);

    await reorg(1);
    await indexer.sync();
    expect(await jobRow(first)).toBeUndefined();

    const other = keccak256(toHex("another task"));
    expect(await market.createJob(other)).toBe(first);
    await indexer.sync();
    expect((await jobRow(first))?.spec_hash).toBe(other);
  });

  it("follows a transaction that moved to another block", async () => {
    await market.settleBlocks();
    const jobId = await market.createJob(specHash);
    await indexer.sync();
    const before = await jobRow(jobId);
    const { input, from, to } = await client.getTransaction({
      hash: String(
        (await sql`select tx_hash from chain_events where job_id = ${jobId} and canonical`)[0]
          ?.tx_hash,
      ) as `0x${string}`,
    });

    await market.test.mine({ blocks: 1 });
    // The two newest blocks are replaced, and the transaction is now in the second one.
    await reorg(2, [[{ from, to, input, gas: "0xf4240" }, 1]]);
    await indexer.sync();
    const after = await jobRow(jobId);
    expect(after?.updated_block).toBe((before?.updated_block as bigint) + 1n);
    expect(after).toMatchObject({ acp_state: "open", spec_hash: specHash });
    const [count] = await sql`
      select count(*)::int as events from chain_events where job_id = ${jobId} and canonical`;
    expect(count?.events).toBe(2);
  });

  it("does not take an RPC that is behind for a reorg", async () => {
    const jobId = await market.fundedJob(specHash);
    await indexer.sync();
    const head = await client.getBlock({ blockTag: "latest" });
    const lagging: ChainClient = {
      ...client,
      getBlock: ((args: { blockTag?: string }) =>
        client.getBlock(
          args.blockTag === "latest" ? { blockNumber: head.number - 1n } : (args as never),
        )) as ChainClient["getBlock"],
    };
    await new Indexer({ sql, client: lagging, deployment: chain.deployment, log }).sync();
    expect((await jobRow(jobId))?.acp_state).toBe("funded");
    const [cursor] = await sql`select latest from chain_cursor`;
    expect(cursor?.latest).toBe(head.number);
  });

  describe("when a reorg comes in the middle of a turn", () => {
    /** Requests one after the other, and `change` right before the one with this number. */
    function interruptedClient(step: number, finalized: bigint, change: () => Promise<void>) {
      let requests = 0;
      let queue: Promise<unknown> = Promise.resolve();
      const inOrder = <T>(request: () => Promise<T>): Promise<T> => {
        const isNow = requests++ === step;
        const answer = queue.then(async () => {
          if (isNow) await change();
          return request();
        });
        queue = answer.catch(() => {});
        return answer;
      };
      const interrupted = {
        ...client,
        getBlock: (args: { blockTag?: string }) =>
          inOrder(() =>
            client.getBlock(
              args.blockTag === "finalized" ? { blockNumber: finalized } : (args as never),
            ),
          ),
        getLogs: (args: object) => inOrder(() => client.getLogs(args)),
      } as ChainClient;
      return { interrupted, wasInterrupted: () => requests > step };
    }

    it.each([
      { logRange: 200n, newBlocks: 2 },
      { logRange: 2n, newBlocks: 3 },
    ])(
      "ends up right with $logRange blocks per query",
      async ({ logRange, newBlocks }) => {
        const { commerce, court, marketHook } = chain.deployment;
        const settings = { sql, deployment: chain.deployment, log };
        const input = encodeFunctionData({
          abi: agenticCommerceAbi,
          functionName: "createJob",
          args: [zeroAddress, court, 4_000_000_000n, specHash, marketHook],
        });
        const createJob = { from: LOCAL_ACCOUNTS.client, to: commerce, input, gas: "0xf4240" };
        const jobId = await market.fundedJob(specHash);

        for (let step = 0; ; step++) {
          // One turn sees the submission. The reorg removes it, and another job appears in the block after it.
          const finalized = await client.getBlockNumber();
          await market.submit(jobId, patchHash);
          const { interrupted: calm } = interruptedClient(-1, finalized, () => Promise.resolve());
          await new Indexer({ ...settings, client: calm }).sync();
          expect((await jobRow(jobId))?.acp_state).toBe("submitted");
          await market.test.mine({ blocks: newBlocks });
          const { interrupted, wasInterrupted } = interruptedClient(step, finalized, () =>
            reorg(newBlocks + 1, [[createJob, 1]]),
          );
          const following = new Indexer({ ...settings, client: interrupted, logRange });
          // This turn may notice that something is wrong. The next one has to put it right.
          await following.sync().catch(() => {});
          if (wasInterrupted()) {
            await following.sync();
            expect((await jobRow(jobId))?.acp_state).toBe("funded");
            expect((await jobRow(jobId + BigInt(step) + 1n))?.acp_state).toBe("open");
            continue;
          }
          // The reorg has been in front of every request of a turn.
          expect(step).toBeGreaterThan(4);
          const followed = await tables();
          await indexer.reset();
          await new Indexer({ ...settings, client: calm }).sync();
          expect(await tables()).toBe(followed);
          return;
        }
      },
      60_000,
    );
  });

  it("starts over when everything it remembers is gone and nothing was final", async () => {
    // Contracts that are so new that not even the block before them is final.
    const deployment = { ...chain.deployment, startBlock: (await client.getBlockNumber()) + 1n };
    const young = {
      ...client,
      getBlock: (args: { blockTag?: string }) =>
        client.getBlock(args.blockTag === "finalized" ? { blockNumber: 0n } : (args as never)),
    } as ChainClient;
    const following = new Indexer({ sql, client: young, deployment, log });
    const jobId = await market.createJob(specHash);
    await following.sync();
    expect((await jobRow(jobId))?.acp_state).toBe("open");

    await reorg(1);
    await following.sync();
    expect(await jobRow(jobId)).toBeUndefined();
    expect(await market.createJob(specHash)).toBe(jobId);
    await following.sync();
    expect((await jobRow(jobId))?.acp_state).toBe("open");
  });

  it("refuses to go on when a finalized block has changed", async () => {
    await market.fundedJob(specHash);
    await indexer.sync();
    await reorg(6);
    await expect(indexer.sync()).rejects.toThrow("below a finalized block");
  });

  it("gives identical tables when everything is read again", async () => {
    const paid = await market.fundedJob(specHash);
    await market.submit(paid, patchHash);
    await indexer.sync();
    await market.vote(paid, "fail", resultHash);
    await market.finalize(paid);
    await market.fundedJob(specHash);
    await market.settleBlocks();
    await indexer.sync();
    const before = await tables();

    await indexer.reset();
    expect(await tables()).toBe("[[],[]]");
    await indexer.sync();
    expect(await tables()).toBe(before);
  });

  it("refuses a database that follows another deployment", async () => {
    await indexer.sync();
    const other = { ...chain.deployment, commerce: LOCAL_ACCOUNTS.stranger };
    const confused = new Indexer({ sql, client, deployment: other, log });
    await expect(confused.sync()).rejects.toThrow("another deployment");
  });

  it("catches up after a long pause within the limits of a public RPC", async () => {
    const deployment = { ...chain.deployment, startBlock: await client.getBlockNumber() };
    const jobId = await market.fundedJob(specHash);
    await market.test.mine({ blocks: 2500 });
    await market.submit(jobId, patchHash);

    const rpc = await startPublicRpc(chain.rpcUrl, { safeBehind: 400, finalizedBehind: 2000 });
    try {
      const limited = await connectChain(rpc.url, deployment);
      await new Indexer({ sql, client: limited, deployment, log }).sync();
      // Base makes five blocks per second, so it has to manage without a request for each of them.
      expect(rpc.seen.get("/")?.answered).toBeLessThan(100);
    } finally {
      await rpc.stop();
    }
    expect(await jobRow(jobId)).toMatchObject({ acp_state: "submitted", deliverable: patchHash });
  }, 30_000);
});
