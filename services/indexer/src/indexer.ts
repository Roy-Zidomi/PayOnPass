import { type Database, JOB_CHANNEL, type Transaction } from "@payonpass/shared/db";
import type { ChainClient, Deployment, Logger } from "@payonpass/shared/node";

import { type ChainEvent, decodeLogs, type StoredEvent } from "./decode.ts";
import { type JobProjection, projectJob } from "./project.ts";

/** Blocks read in one log query. https://sepolia.base.org refuses more than 200 (seen on 2026-12-28). */
export const LOG_RANGE = 200n;

/** Blocks asked for at the same time. The same RPC answers 25 requests per second, and not only ours. */
const BLOCKS_AT_ONCE = 10;

interface Block {
  number: bigint;
  hash: string;
  timestamp: bigint;
}

interface Heads {
  latest: Block;
  safe: bigint;
  finalized: Block;
}

interface Cursor {
  latest: bigint;
  finalized: bigint;
}

export interface IndexerOptions {
  sql: Database;
  client: ChainClient;
  deployment: Deployment;
  log: Logger;
  logRange?: bigint;
}

const CHANGED = "the chain changed while it was being read";

/**
 * Copies events of the market contracts into the database and keeps the job tables in step with them.
 *
 * A reorg is normal. The chain is read in ranges, and the last block of each range is remembered by its hash until
 * it is final. When that hash no longer matches, the events after the last block that does are marked as gone and
 * every job they touched is built again.
 *
 * Not every block is remembered, because Base makes five per second. See docs/decisions/0012.
 */
export class Indexer {
  readonly #sql: Database;
  readonly #client: ChainClient;
  readonly #deployment: Deployment;
  readonly #log: Logger;
  readonly #logRange: bigint;

  constructor(options: IndexerOptions) {
    this.#sql = options.sql;
    this.#client = options.client;
    this.#deployment = options.deployment;
    this.#log = options.log;
    this.#logRange = options.logRange ?? LOG_RANGE;
    if (this.#logRange < 1n) throw new Error("a log query has to cover at least one block");
  }

  /** Catches up with the chain. */
  async sync(): Promise<void> {
    const heads = await this.#heads();
    const cursor = await this.#cursor();
    let { latest } = cursor;
    const fork = await this.#fork(heads, cursor.finalized);
    if (fork !== null) {
      this.#log.warn({ from: latest, to: fork }, "reorg: going back");
      await this.#rewind(fork);
      latest = fork;
    }
    // The RPC may answer from a node that is a few blocks behind. That is not a reorg.
    if (heads.latest.number < latest) return;
    let from = latest + 1n;
    do {
      const to = this.#lastOf(from, heads);
      await this.#advance(from, to, heads);
      from = to + 1n;
    } while (from <= heads.latest.number);
  }

  /** Forgets everything that came from the chain, so that the next `sync` reads it again. */
  async reset(): Promise<void> {
    const { chainId } = this.#deployment;
    await this.#sql.begin(async (tx) => {
      await tx`delete from jobs where chain_id = ${chainId}`;
      await tx`delete from chain_events where chain_id = ${chainId}`;
      await tx`delete from chain_blocks where chain_id = ${chainId}`;
      await tx`delete from chain_cursor where chain_id = ${chainId}`;
    });
  }

  async #heads(): Promise<Heads> {
    const [latest, safe, finalized] = await Promise.all([
      this.#client.getBlock({ blockTag: "latest" }),
      this.#client.getBlock({ blockTag: "safe" }),
      this.#client.getBlock({ blockTag: "finalized" }),
    ]);
    return { latest, safe: safe.number, finalized };
  }

  async #cursor(): Promise<Cursor> {
    const { chainId, commerce, startBlock } = this.#deployment;
    const [row] = await this.#sql<{ commerce: string; latest: bigint; finalized: bigint }[]>`
      select commerce, latest, finalized from chain_cursor where chain_id = ${chainId}`;
    if (!row) return { latest: startBlock - 1n, finalized: startBlock - 1n };
    if (row.commerce !== commerce) {
      throw new Error("this database follows another deployment. Use an empty one.");
    }
    return row;
  }

  /** The block to go back to, if the newest one we remember is not part of the chain any more. */
  async #fork(heads: Heads, finalized: bigint): Promise<bigint | null> {
    const remembered = await this.#sql<{ number: bigint; hash: string }[]>`
      select number, hash from chain_blocks where chain_id = ${this.#deployment.chainId}
      order by number desc`;
    const reachable = remembered.filter(({ number }) => number <= heads.latest.number);
    for (const { number, hash } of reachable) {
      const block =
        number === heads.latest.number
          ? heads.latest
          : await this.#client.getBlock({ blockNumber: number });
      if (block.hash === hash) return number === reachable[0]?.number ? null : number;
    }
    const oldest = remembered.at(-1);
    if (oldest && oldest.number <= finalized) {
      throw new Error("the chain changed below a finalized block. Check the RPC, then rebuild.");
    }
    // The contracts are so new that nothing was final yet.
    return reachable.length > 0 ? this.#deployment.startBlock - 1n : null;
  }

  async #rewind(fork: bigint): Promise<void> {
    const { chainId } = this.#deployment;
    await this.#sql.begin(async (tx) => {
      const gone = await tx<{ job_id: bigint | null }[]>`
        update chain_events set canonical = false
        where chain_id = ${chainId} and canonical and block_number > ${fork}
        returning job_id`;
      await tx`delete from chain_blocks where chain_id = ${chainId} and number > ${fork}`;
      await tx`update chain_cursor set latest = ${fork} where chain_id = ${chainId}`;
      await this.#project(tx, jobIds(gone.map((row) => row.job_id)));
    });
  }

  /** Ranges also end at the finalized block, because no reorg can go back further than that. */
  #lastOf(from: bigint, { latest, finalized }: Heads): bigint {
    const last = from + this.#logRange - 1n;
    const limit = from <= finalized.number ? finalized.number : latest.number;
    return last < limit ? last : limit;
  }

  async #advance(from: bigint, to: bigint, heads: Heads): Promise<void> {
    const { chainId, commerce, court, marketHook } = this.#deployment;
    // The end of the range is read before its logs. If the chain changes in between, the end is not part of it
    // any more, so the next turn notices and reads this range again. The other way round, it would not notice.
    const end = await this.#endOf(from, to, heads);
    const events =
      from > to
        ? []
        : decodeLogs(
            await this.#client.getLogs({
              address: [commerce, court, marketHook],
              fromBlock: from,
              toBlock: to,
            }),
          );
    const blocks = await this.#readBlocks(events.map((event) => event.blockNumber));
    for (const event of events) {
      if (blocks.get(event.blockNumber)?.hash !== event.blockHash) throw new Error(CHANGED);
    }

    await this.#sql.begin(async (tx) => {
      if (events.length > 0) await storeEvents(tx, chainId, events, blocks);
      if (end) {
        await tx`
          insert into chain_blocks (chain_id, number, hash)
          values (${chainId}, ${end.number}, ${end.hash})
          on conflict (chain_id, number) do update set hash = excluded.hash`;
      }
      // The newest one that is final stays. It shows whether this is still the same chain.
      await tx`
        delete from chain_blocks where chain_id = ${chainId} and number < (
          select max(number) from chain_blocks
          where chain_id = ${chainId} and number <= ${heads.finalized.number})`;
      await tx`
        insert into chain_cursor (chain_id, commerce, latest, latest_time, safe, finalized)
        values (${chainId}, ${commerce}, ${to}, ${heads.latest.timestamp}, ${heads.safe},
          ${heads.finalized.number})
        on conflict (chain_id) do update set
          latest = excluded.latest, latest_time = excluded.latest_time,
          safe = excluded.safe, finalized = excluded.finalized, updated_at = now()`;
      const touched = jobIds(events.map((event) => event.jobId));
      await this.#project(tx, touched);
      await this.#updateFinality(tx);
    });
    if (events.length > 0) {
      this.#log.info({ from, to, events: events.length }, "indexed");
    }
  }

  /**
   * The last block of a range, to be remembered. Null if it is older than the finalized one.
   *
   * The block in front of the range has to be on the same chain. So it must have been looked at after the end was
   * read, or together with it. For the two heads this is always the case: they are the first thing in every turn.
   */
  async #endOf(from: bigint, to: bigint, { latest, finalized }: Heads): Promise<Block | null> {
    if (to < finalized.number) return null;
    if (to === finalized.number) return finalized;
    if (to === latest.number) return latest;
    const before = from - 1n;
    const [end, previous] = await Promise.all([
      this.#client.getBlock({ blockNumber: to }),
      this.#client.getBlock({ blockNumber: before }),
    ]);
    const [remembered] = await this.#sql<{ hash: string }[]>`
      select hash from chain_blocks
      where chain_id = ${this.#deployment.chainId} and number = ${before}`;
    if (remembered && remembered.hash !== previous.hash) throw new Error(CHANGED);
    return end;
  }

  async #readBlocks(numbers: bigint[]): Promise<Map<bigint, Block>> {
    const unique = [...new Set(numbers)];
    const blocks = new Map<bigint, Block>();
    for (let i = 0; i < unique.length; i += BLOCKS_AT_ONCE) {
      const some = unique.slice(i, i + BLOCKS_AT_ONCE);
      const found = await Promise.all(
        some.map((blockNumber) => this.#client.getBlock({ blockNumber })),
      );
      for (const block of found) blocks.set(block.number, block);
    }
    return blocks;
  }

  /** Builds the given jobs again from their events. */
  async #project(tx: Transaction, ids: bigint[]): Promise<void> {
    const { chainId } = this.#deployment;
    for (const jobId of ids) {
      const events = await loadEvents(tx, chainId, jobId);
      const job = projectJob(events, this.#deployment);
      await tx`delete from verdicts where chain_id = ${chainId} and job_id = ${jobId}`;
      if (job) await storeJob(tx, chainId, jobId, job);
      else await tx`delete from jobs where chain_id = ${chainId} and job_id = ${jobId}`;
      await tx.notify(JOB_CHANNEL, jobId.toString());
    }
  }

  /** A job is as certain as the block of its newest event. */
  async #updateFinality(tx: Transaction): Promise<void> {
    const changed = await tx<{ job_id: bigint }[]>`
      with graded as (
        select jobs.chain_id, jobs.job_id,
          case when updated_block <= finalized then 'finalized'
               when updated_block <= safe then 'safe'
               else 'latest' end as grade
        from jobs join chain_cursor using (chain_id)
        where chain_id = ${this.#deployment.chainId} and finality <> 'finalized'
      )
      update jobs set finality = graded.grade from graded
      where jobs.chain_id = graded.chain_id and jobs.job_id = graded.job_id
        and jobs.finality <> graded.grade
      returning jobs.job_id`;
    for (const row of changed) await tx.notify(JOB_CHANNEL, row.job_id.toString());
  }
}

async function storeEvents(
  tx: Transaction,
  chainId: number,
  events: ChainEvent[],
  blocks: Map<bigint, Block>,
): Promise<void> {
  const rows = events.map((event) => ({
    chain_id: chainId,
    block_hash: event.blockHash,
    tx_hash: event.txHash,
    log_index: event.logIndex,
    block_number: event.blockNumber,
    block_time: blocks.get(event.blockNumber)?.timestamp ?? 0n,
    name: event.name,
    job_id: event.jobId,
    payload: tx.json(event.payload),
  }));
  // The same block can come back after a second reorg. Its events are then valid again.
  await tx`
    insert into chain_events ${tx(rows)}
    on conflict (block_hash, tx_hash, log_index) do update set canonical = true`;
}

async function loadEvents(tx: Transaction, chainId: number, jobId: bigint): Promise<StoredEvent[]> {
  const rows = await tx<
    {
      block_hash: string;
      block_number: bigint;
      block_time: bigint;
      tx_hash: string;
      log_index: number;
      name: string;
      payload: Record<string, string | number>;
    }[]
  >`
    select block_hash, block_number, block_time, tx_hash, log_index, name, payload from chain_events
    where chain_id = ${chainId} and job_id = ${jobId} and canonical
    order by block_number, log_index`;
  return rows.map((row) => ({
    blockHash: row.block_hash,
    blockNumber: row.block_number,
    blockTime: row.block_time,
    txHash: row.tx_hash,
    logIndex: row.log_index,
    name: row.name,
    jobId,
    payload: row.payload,
  }));
}

async function storeJob(
  tx: Transaction,
  chainId: number,
  jobId: bigint,
  job: JobProjection,
): Promise<void> {
  const row = {
    spec_hash: job.specHash,
    client: job.client,
    provider: job.provider,
    price: job.price,
    work_seconds: job.workSeconds,
    budget: job.budget,
    prepaid: job.prepaid,
    acp_state: job.acpState,
    court_state: job.courtState,
    deliverable: job.deliverable,
    commit_deadline: job.commitDeadline,
    reveal_deadline: job.revealDeadline,
    verdict: job.verdict,
    result_hash: job.resultHash,
    created_time: job.createdTime,
    expired_at: job.expiredAt,
    updated_block: job.updatedBlock,
    finality: "latest",
  };
  await tx`
    insert into jobs ${tx({ chain_id: chainId, job_id: jobId, ...row })}
    on conflict (chain_id, job_id) do update set ${tx(row)}`;
  if (job.votes.length === 0) return;
  await tx`insert into verdicts ${tx(
    job.votes.map((vote) => ({
      chain_id: chainId,
      job_id: jobId,
      round: vote.round,
      verifier: vote.verifier,
      commitment: vote.commitment,
      verdict: vote.verdict,
      result_hash: vote.resultHash,
      paid: vote.paid,
    })),
  )}`;
}

function jobIds(values: (bigint | null)[]): bigint[] {
  return [...new Set(values.filter((value) => value !== null))];
}
