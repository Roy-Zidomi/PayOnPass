import { type Database, JOB_CHANNEL, type Transaction } from "@payonpass/shared/db";
import type { ChainClient, Deployment, Logger } from "@payonpass/shared/node";
import type { GetBlockReturnType } from "viem";

import { type ChainEvent, decodeLogs, type StoredEvent } from "./decode.ts";
import { type JobProjection, projectJob } from "./project.ts";

/** Blocks read in one database transaction. Public RPCs allow about this many per log query. */
const RANGE = 1000n;

interface Block {
  number: bigint;
  hash: string;
  parentHash: string;
  timestamp: bigint;
}

interface Heads {
  latest: Block;
  safe: bigint;
  finalized: bigint;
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
}

/**
 * Copies events of the market contracts into the database and keeps the job tables in step with them.
 *
 * A reorg is normal. Blocks above the last finalized one are remembered by hash. When a hash no longer
 * matches, the events of those blocks are marked as gone and every job they touched is built again.
 */
export class Indexer {
  readonly #sql: Database;
  readonly #client: ChainClient;
  readonly #deployment: Deployment;
  readonly #log: Logger;

  constructor(options: IndexerOptions) {
    this.#sql = options.sql;
    this.#client = options.client;
    this.#deployment = options.deployment;
    this.#log = options.log;
  }

  /** Catches up with the chain. */
  async sync(): Promise<void> {
    const heads = await this.#heads();
    let cursor = await this.#cursor();
    const fork = await this.#lastCommonBlock(cursor, heads);
    // The RPC may answer from a node that is a few blocks behind. That is not a reorg.
    if (fork === heads.latest.number && fork < cursor.latest) return;
    if (fork < cursor.latest) {
      this.#log.warn({ from: cursor.latest, to: fork }, "reorg: going back");
      await this.#rewind(fork);
      cursor = { ...cursor, latest: fork };
    }
    let from = cursor.latest + 1n;
    do {
      const to = from + RANGE - 1n < heads.latest.number ? from + RANGE - 1n : heads.latest.number;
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
    return { latest, safe: safe.number, finalized: finalized.number };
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

  /** The newest block we know that is still part of the chain. */
  async #lastCommonBlock(cursor: Cursor, heads: Heads): Promise<bigint> {
    const known = await this.#sql<{ number: bigint; hash: string }[]>`
      select number, hash from chain_blocks where chain_id = ${this.#deployment.chainId}
      order by number desc`;
    for (const { number, hash } of known) {
      if (number > heads.latest.number) continue;
      const block =
        number === heads.latest.number
          ? heads.latest
          : await this.#client.getBlock({ blockNumber: number });
      if (block.hash === hash) return number;
    }
    if (known.length > 0) {
      throw new Error("the chain changed below a finalized block. Check the RPC, then rebuild.");
    }
    return cursor.latest;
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

  async #advance(from: bigint, to: bigint, heads: Heads): Promise<void> {
    const { chainId, commerce, court, marketHook } = this.#deployment;
    const blocks = new Map<bigint, Block>();
    // Only blocks that can still change need their hash remembered.
    const firstOpen = from > heads.finalized ? from : heads.finalized;
    if (firstOpen <= to) await this.#readBlocks(blocks, range(firstOpen, to));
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
    await this.#readBlocks(
      blocks,
      events.map((event) => event.blockNumber).filter((number) => !blocks.has(number)),
    );
    // The chain may have changed between these requests. Then nothing is stored and the next turn retries.
    await this.#requireOneChain(from, blocks, events);

    await this.#sql.begin(async (tx) => {
      if (events.length > 0) await storeEvents(tx, chainId, events, blocks);
      const open = [...blocks.values()].filter((block) => block.number >= heads.finalized);
      if (open.length > 0) {
        await tx`
          insert into chain_blocks ${tx(
            open.map((block) => ({ chain_id: chainId, number: block.number, hash: block.hash })),
          )}
          on conflict (chain_id, number) do update set hash = excluded.hash`;
      }
      await tx`delete from chain_blocks where chain_id = ${chainId} and number < ${heads.finalized}`;
      await tx`
        insert into chain_cursor (chain_id, commerce, latest, latest_time, safe, finalized)
        values (${chainId}, ${commerce}, ${to}, ${heads.latest.timestamp}, ${heads.safe}, ${heads.finalized})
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

  async #readBlocks(into: Map<bigint, Block>, numbers: bigint[]): Promise<void> {
    const unique = [...new Set(numbers)];
    const found: GetBlockReturnType[] = await Promise.all(
      unique.map((blockNumber) => this.#client.getBlock({ blockNumber })),
    );
    for (const block of found) if (block.number !== null) into.set(block.number, block);
  }

  async #requireOneChain(
    from: bigint,
    blocks: Map<bigint, Block>,
    events: ChainEvent[],
  ): Promise<void> {
    for (const event of events) {
      if (blocks.get(event.blockNumber)?.hash !== event.blockHash) {
        throw new Error("the chain changed while it was being read");
      }
    }
    const [previous] = await this.#sql<{ hash: string }[]>`
      select hash from chain_blocks
      where chain_id = ${this.#deployment.chainId} and number = ${from - 1n}`;
    for (const block of blocks.values()) {
      const parent = block.number === from ? previous?.hash : blocks.get(block.number - 1n)?.hash;
      if (parent !== undefined && parent !== block.parentHash) {
        throw new Error("the chain changed while it was being read");
      }
    }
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

function range(from: bigint, to: bigint): bigint[] {
  return Array.from({ length: Number(to - from + 1n) }, (_, index) => from + BigInt(index));
}
