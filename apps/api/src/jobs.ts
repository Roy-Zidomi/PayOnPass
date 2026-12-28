import type {
  Address,
  AgentRecord,
  CourtState,
  CourtVerdict,
  Finality,
  Hex32,
  HistoryEntry,
  JobDetail,
  JobStatus,
  JobSummary,
  OfferView,
  PreflightStatus,
  RunStatus,
  RunView,
  StopReason,
  TaskSpec,
  VoteVerdict,
  VoteView,
} from "@payonpass/shared";

import type { Context } from "./context.ts";

interface JobRow {
  job_id: bigint;
  spec_hash: Hex32;
  client: Address;
  provider: Address | null;
  price: string | null;
  work_seconds: bigint | null;
  budget: string;
  prepaid: string;
  acp_state: JobStatus;
  funded: boolean;
  court_state: CourtState;
  deliverable: Hex32 | null;
  commit_deadline: bigint | null;
  reveal_deadline: bigint | null;
  verdict: CourtVerdict | null;
  result_hash: Hex32 | null;
  created_time: bigint;
  expired_at: bigint;
  finality: Finality;
  spec: string | null;
  preflight_status: PreflightStatus | null;
}

export interface JobFilter {
  status: readonly JobStatus[];
  client?: string | undefined;
  provider?: string | undefined;
  before?: bigint | undefined;
  limit: number;
}

const JOB_COLUMNS = `jobs.*, spec, preflight_status, exists (
  select 1 from chain_events
  where chain_events.chain_id = jobs.chain_id and chain_events.job_id = jobs.job_id
    and name = 'JobFunded' and canonical
) as funded`;

/** Newest first. `next` is the value of `before` for the following page. */
export async function listJobs(
  context: Context,
  filter: JobFilter,
): Promise<{ jobs: JobSummary[]; next: string | null }> {
  const { sql, deployment } = context;
  const rows = await sql<JobRow[]>`
    select ${sql.unsafe(JOB_COLUMNS)} from jobs left join task_specs using (spec_hash)
    where chain_id = ${deployment.chainId}
      ${filter.status.length > 0 ? sql`and acp_state in ${sql(filter.status)}` : sql``}
      ${filter.client ? sql`and client = ${filter.client.toLowerCase()}` : sql``}
      ${filter.provider ? sql`and provider = ${filter.provider.toLowerCase()}` : sql``}
      ${filter.before ? sql`and job_id < ${filter.before}` : sql``}
    order by job_id desc limit ${filter.limit + 1}`;
  const page = rows.slice(0, filter.limit);
  const last = page.at(-1);
  return {
    jobs: page.map((row) => summary(context, row)),
    next: rows.length > page.length && last ? last.job_id.toString() : null,
  };
}

export async function readJob(context: Context, jobId: bigint): Promise<JobDetail | null> {
  const { sql, deployment } = context;
  const { chainId } = deployment;
  const [[row], offers, votes, runs, history] = await Promise.all([
    sql<JobRow[]>`
      select ${sql.unsafe(JOB_COLUMNS)} from jobs left join task_specs using (spec_hash)
      where chain_id = ${chainId} and job_id = ${jobId}`,
    readOffers(context, jobId),
    sql<
      {
        verifier: Address;
        commitment: Hex32;
        verdict: VoteVerdict | null;
        result_hash: Hex32 | null;
        paid: string;
      }[]
    >`
      select verifier, commitment, verdict, result_hash, paid from verdicts
      where chain_id = ${chainId} and job_id = ${jobId} order by verifier`,
    sql<RunRow[]>`
      select * from agent_runs where chain_id = ${chainId} and job_id = ${jobId}
      order by started_at desc limit 1`,
    sql<
      {
        name: string;
        payload: Record<string, string | number>;
        tx_hash: Hex32;
        block_time: bigint;
        finality: Finality;
      }[]
    >`
      select name, payload, tx_hash, block_time,
        case when block_number <= finalized then 'finalized'
             when block_number <= safe then 'safe' else 'latest' end as finality
      from chain_events join chain_cursor using (chain_id)
      where chain_id = ${chainId} and job_id = ${jobId} and canonical
      order by block_number, log_index`,
  ]);
  if (!row) return null;
  // The job number was given to another task by a reorg. Offers for the old one no longer count.
  const current = offers.filter((offer) => offer.specHash === row.spec_hash);
  return {
    ...summary(context, row),
    spec: specOf(row),
    preflight: row.preflight_status,
    offers: current.map(({ specHash: _, ...offer }) => offer),
    votes: votes.map((vote): VoteView => ({
      verifier: vote.verifier,
      commitment: vote.commitment,
      verdict: vote.verdict,
      resultHash: vote.result_hash,
      paid: vote.paid,
    })),
    run: runs[0] ? runView(runs[0]) : null,
    history: history.map((entry): HistoryEntry => ({
      name: entry.name,
      payload: entry.payload,
      txHash: entry.tx_hash,
      time: Number(entry.block_time),
      finality: entry.finality,
    })),
  };
}

function summary({ market }: Context, row: JobRow): JobSummary {
  const expiredAt = Number(row.expired_at);
  return {
    jobId: row.job_id.toString(),
    specHash: row.spec_hash,
    title: specOf(row)?.title ?? null,
    client: row.client,
    provider: row.provider,
    price: row.price,
    budget: row.budget,
    prepaid: row.prepaid,
    workSeconds: numberOrNull(row.work_seconds),
    status: row.acp_state,
    funded: row.funded,
    court: row.court_state,
    deliverable: row.deliverable,
    commitDeadline: numberOrNull(row.commit_deadline),
    revealDeadline: numberOrNull(row.reveal_deadline),
    verdict: row.verdict,
    resultHash: row.result_hash,
    createdAt: Number(row.created_time),
    submitDeadline: expiredAt - market.settlementSeconds,
    expiredAt,
    finality: row.finality,
  };
}

const specOf = (row: { spec: string | null }) =>
  row.spec === null ? null : (JSON.parse(row.spec) as TaskSpec);

const numberOrNull = (value: bigint | null) => (value === null ? null : Number(value));

async function readOffers(
  context: Context,
  jobId: bigint,
): Promise<(OfferView & { specHash: Hex32 })[]> {
  const { sql, deployment } = context;
  const rows = await sql<
    {
      id: string;
      spec_hash: Hex32;
      agent: Address;
      name: string;
      price: string;
      work_seconds: bigint;
      expires_at: bigint;
      signature: `0x${string}`;
    }[]
  >`
    select offers.*, agents.name from offers join agents on agents.wallet = offers.agent
    where chain_id = ${deployment.chainId} and job_id = ${jobId}
    order by price, offers.created_at`;
  const records = await readRecords(
    context,
    rows.map((row) => row.agent),
  );
  return rows.map((row) => ({
    id: row.id,
    specHash: row.spec_hash,
    agent: row.agent,
    agentName: row.name,
    price: row.price,
    workSeconds: Number(row.work_seconds),
    expiresAt: Number(row.expires_at),
    signature: row.signature,
    record: records.get(row.agent) ?? EMPTY_RECORD,
  }));
}

export const EMPTY_RECORD: AgentRecord = { paid: 0, failed: 0, missed: 0, active: 0, earned: "0" };

/**
 * What happened to the jobs of each agent, counted from the chain. INVALID and inconclusive outcomes are left
 * out, because they say nothing about the agent (PRD 6.2).
 */
export async function readRecords(
  { sql, deployment }: Context,
  wallets: readonly Address[],
): Promise<Map<Address, AgentRecord>> {
  if (wallets.length === 0) return new Map();
  const rows = await sql<
    {
      provider: Address;
      paid: number;
      failed: number;
      missed: number;
      active: number;
      earned: string;
    }[]
  >`
    select jobs.provider,
      count(*) filter (where acp_state = 'completed')::int as paid,
      count(*) filter (where verdict = 'fail')::int as failed,
      count(*) filter (where acp_state in ('rejected', 'expired') and deliverable is null
        and price is not null and budget > 0 and exists (
          select 1 from chain_events funded
          where funded.chain_id = jobs.chain_id and funded.job_id = jobs.job_id
            and funded.name = 'JobFunded' and funded.canonical))::int as missed,
      count(*) filter (where acp_state in ('funded', 'submitted'))::int as active,
      coalesce(sum(released.amount), 0)::text as earned
    from jobs left join lateral (
      select (payload ->> 'amount')::numeric as amount from chain_events
      where chain_events.chain_id = jobs.chain_id and chain_events.job_id = jobs.job_id
        and name = 'PaymentReleased' and canonical
    ) released on true
    where jobs.chain_id = ${deployment.chainId} and jobs.provider in ${sql(wallets)}
    group by jobs.provider`;
  return new Map(rows.map(({ provider, ...record }) => [provider, record]));
}

export interface RunRow {
  id: string;
  agent: Address;
  model: string;
  scripted: boolean;
  status: RunStatus;
  stop_reason: StopReason | null;
  steps: number;
  cost_usd: string;
  trace_sha256: Hex32 | null;
  updated_at: Date;
}

export function runView(row: RunRow): RunView {
  return {
    id: row.id,
    agent: row.agent,
    model: row.model,
    scripted: row.scripted,
    status: row.status,
    stopReason: row.stop_reason,
    steps: row.steps,
    costUsd: row.cost_usd,
    trace: row.trace_sha256,
    updatedAt: Math.floor(row.updated_at.getTime() / 1000),
  };
}
