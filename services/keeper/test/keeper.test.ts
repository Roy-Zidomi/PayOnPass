import { Indexer } from "@payonpass/indexer";
import { agenticCommerceAbi, jobStatusFrom } from "@payonpass/shared";
import { connectDatabase, type Database, migrate } from "@payonpass/shared/db";
import { type ChainClient, connectChain, createLogger } from "@payonpass/shared/node";
import {
  LOCAL_ACCOUNTS,
  localAccount,
  type LocalChain,
  type LocalDatabase,
  LocalMarket,
  startChain,
  startDatabase,
} from "@payonpass/shared/testing";
import { keccak256, toHex } from "viem";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { Keeper, type KeeperOptions } from "../src/keeper.ts";

const specHash = keccak256(toHex("a task"));
const patchHash = keccak256(toHex("a patch"));
const resultHash = keccak256(toHex("a result"));
const HOUR = 3600;

let chain: LocalChain;
let database: LocalDatabase;
let sql: Database;
let client: ChainClient;
let market: LocalMarket;
let indexer: Indexer;
const log = createLogger("keeper-test");
log.level = "silent";

beforeAll(async () => {
  [chain, database] = await Promise.all([
    startChain({ name: "test-keeper", verifiers: [LOCAL_ACCOUNTS.verifier] }),
    startDatabase({ name: "test-keeper" }),
  ]);
  sql = connectDatabase(database.url);
  await migrate(sql);
  client = await connectChain(chain.rpcUrl, chain.deployment);
  market = new LocalMarket(chain.rpcUrl, chain.deployment);
  indexer = new Indexer({ sql, client, deployment: chain.deployment, log });
}, 90_000);

afterAll(async () => {
  await sql.end();
  await Promise.all([chain.stop(), database.stop()]);
});

beforeEach(async () => {
  await sql`delete from tx_outbox`;
});

const keeper = (options: Partial<KeeperOptions> = {}) =>
  new Keeper({
    sql,
    client,
    rpcUrl: chain.rpcUrl,
    deployment: chain.deployment,
    account: localAccount("keeper"),
    log,
    ...options,
  });

/** Lets the keeper work until it has nothing left to do for this job. */
async function run(worker: Keeper, turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await indexer.sync();
    await worker.turn();
  }
}

async function judgedJob(verdict: "pass" | "fail" = "pass"): Promise<bigint> {
  const jobId = await market.fundedJob(specHash);
  await market.submit(jobId, patchHash);
  await market.vote(jobId, verdict, resultHash);
  await indexer.sync();
  return jobId;
}

const statusOf = async (jobId: bigint) =>
  jobStatusFrom(
    (
      await client.readContract({
        address: chain.deployment.commerce,
        abi: agenticCommerceAbi,
        functionName: "getJob",
        args: [jobId],
      })
    ).status,
  );

const outbox = () =>
  sql`select idempotency_key, status, attempts, tx_hashes, last_error from tx_outbox order by created_at`;

/** What the account gained while `work` ran. */
async function gain(account: `0x${string}`, work: () => Promise<unknown>): Promise<bigint> {
  const before = await market.balanceOf(account);
  await work();
  return (await market.balanceOf(account)) - before;
}

const sentByKeeper = () => client.getTransactionCount({ address: LOCAL_ACCOUNTS.keeper });

describe("Keeper", () => {
  it("pays the agent once the votes are in", async () => {
    const jobId = await judgedJob("pass");
    expect(await gain(LOCAL_ACCOUNTS.agent, () => run(keeper()))).toBe(49_000_000n);
    expect(await statusOf(jobId)).toBe("completed");
    expect(await outbox()).toMatchObject([
      { idempotency_key: `${jobId}:finalize:1`, status: "confirmed", attempts: 1 },
    ]);
  });

  it("DNA3 pays once when two keepers work at the same time", async () => {
    const jobId = await judgedJob("pass");
    const before = await sentByKeeper();
    const other = connectDatabase(database.url);
    const paid = await gain(LOCAL_ACCOUNTS.agent, async () => {
      for (let i = 0; i < 6; i++) {
        const first = keeper();
        const second = keeper({ sql: other });
        await indexer.sync();
        await Promise.all([
          first.asOnlyKeeper(() => first.turn()),
          second.asOnlyKeeper(() => second.turn()),
        ]);
      }
    });
    await other.end();
    expect(paid).toBe(49_000_000n);
    expect((await sentByKeeper()) - before).toBe(1);
    expect(await statusOf(jobId)).toBe("completed");
  });

  it("DNA3 sends the stored transaction again after a crash, not a new one", async () => {
    await judgedJob("pass");
    const before = await sentByKeeper();
    // The process dies after storing the transaction, before the node has seen it.
    const dying: ChainClient = {
      ...client,
      sendRawTransaction: () => Promise.reject(new Error("connection lost")),
    };
    const paid = await gain(LOCAL_ACCOUNTS.agent, async () => {
      await keeper({ client: dying }).turn();
      const [stored] = await outbox();
      expect(stored).toMatchObject({ status: "sent", attempts: 1, last_error: "connection lost" });
      expect(await sentByKeeper()).toBe(before);

      await run(keeper({ resendAfterSeconds: 0 }));
      const [done] = await outbox();
      expect(done).toMatchObject({ status: "confirmed", attempts: 1 });
      expect(done?.tx_hashes).toEqual(stored?.tx_hashes);
    });
    expect(paid).toBe(49_000_000n);
    expect((await sentByKeeper()) - before).toBe(1);
  });

  it("DNA3 replaces a stuck transaction under the same nonce", async () => {
    await judgedJob("pass");
    const before = await sentByKeeper();
    const hasty = keeper({ replaceAfterSeconds: 0 });
    const paid = await gain(LOCAL_ACCOUNTS.agent, async () => {
      await market.test.setAutomine(false);
      await hasty.turn();
      await hasty.turn();
      const [waiting] = await outbox();
      expect(waiting).toMatchObject({ status: "sent", attempts: 2 });
      expect(new Set(waiting?.tx_hashes as string[]).size).toBe(2);
      await market.test.setAutomine(true);
      await market.test.mine({ blocks: 1 });
      await run(keeper());
    });
    expect(paid).toBe(49_000_000n);
    expect((await sentByKeeper()) - before).toBe(1);
    expect(await outbox()).toMatchObject([{ status: "confirmed" }]);
  });

  it("does nothing when somebody else was faster", async () => {
    const jobId = await judgedJob("fail");
    const before = await sentByKeeper();
    await sql`
      insert into tx_outbox (idempotency_key, chain_id, job_id, action, round, status)
      values (${`${jobId}:finalize:1`}, 31337, ${jobId}, 'finalize', 1, 'planned')`;
    await market.finalize(jobId);
    await run(keeper(), 3);
    expect(await outbox()).toMatchObject([
      { status: "obsolete", attempts: 0, last_error: "somebody else did it" },
    ]);
    expect(await sentByKeeper()).toBe(before);
  });

  it("finalizes again after a reorg removed the payment", async () => {
    const jobId = await judgedJob("pass");
    await market.settleBlocks();
    const paid = await gain(LOCAL_ACCOUNTS.agent, async () => {
      await run(keeper(), 3);
      expect(await statusOf(jobId)).toBe("completed");
      await client.request({ method: "anvil_reorg", params: [1, []] } as never);
      expect(await statusOf(jobId)).toBe("submitted");
      await run(keeper());
    });
    expect(paid).toBe(49_000_000n);
    expect(await statusOf(jobId)).toBe("completed");
  });

  it("returns budget and fee when the agent misses the deadline", async () => {
    const before = await market.balanceOf(LOCAL_ACCOUNTS.client);
    const jobId = await market.fundedJob(specHash);
    await run(keeper(), 2);
    expect(await statusOf(jobId)).toBe("funded");

    // Past the last second for a submission, long before expiry.
    await market.warp(25 * HOUR + 60);
    await run(keeper());
    expect(await statusOf(jobId)).toBe("rejected");
    // fundedJob minted 50.50 for the client, and all of it is back.
    expect((await market.balanceOf(LOCAL_ACCOUNTS.client)) - before).toBe(50_500_000n);
    expect(await outbox()).toMatchObject([
      { idempotency_key: `${jobId}:rejectNoSubmission:1`, status: "confirmed" },
    ]);
  });

  it("DNA4 refunds a job nobody judged, and the fee once the round is over", async () => {
    const before = await market.balanceOf(LOCAL_ACCOUNTS.client);
    const jobId = await market.fundedJob(specHash);
    await market.submit(jobId, patchHash);
    await market.warp(32 * HOUR);
    await run(keeper());
    // No vote was cast: the round ends without a verdict, which refunds everything.
    expect(await statusOf(jobId)).toBe("rejected");
    expect((await market.balanceOf(LOCAL_ACCOUNTS.client)) - before).toBe(50_500_000n);
  });

  it("DNA4 refunds an expired job and then its prepaid fee", async () => {
    const before = await market.balanceOf(LOCAL_ACCOUNTS.client);
    const jobId = await market.fundedJob(specHash);
    await market.warp(32 * HOUR);
    await run(keeper(), 8);
    expect(await statusOf(jobId)).toBe("expired");
    expect((await market.balanceOf(LOCAL_ACCOUNTS.client)) - before).toBe(50_500_000n);
    expect(await outbox()).toMatchObject([
      { idempotency_key: `${jobId}:claimRefund:1`, status: "confirmed" },
      { idempotency_key: `${jobId}:reclaimPrepaid:1`, status: "confirmed" },
    ]);
  });
});
