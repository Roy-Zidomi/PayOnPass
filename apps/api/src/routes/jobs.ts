import { PassThrough } from "node:stream";

import {
  type Address,
  AmountString,
  Evidence,
  type EvidenceView,
  Hex32,
  type Hex32 as Hash,
  type JobDetail,
  JOB_STATUSES,
  offerTypedData,
  RUN_STATUSES,
  STOP_REASONS,
  type UploadTicket,
} from "@payonpass/shared";
import type { FastifyInstance } from "fastify";
import { type Hex, verifyTypedData } from "viem";
import { z } from "zod";

import { requireWallet } from "../auth.ts";
import type { Context } from "../context.ts";
import { HttpError, notFound, parse } from "../errors.ts";
import { listJobs, readJob, type RunRow, runView } from "../jobs.ts";

const JobId = z
  .string()
  .regex(/^[1-9][0-9]{0,17}$/)
  .transform((value) => BigInt(value));
const AddressText = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const Filter = z.object({
  /** May be repeated: `?status=funded&status=submitted`. */
  status: z.preprocess(
    (value) => (typeof value === "string" ? [value] : value),
    z.array(z.enum(JOB_STATUSES)).default([]),
  ),
  client: AddressText.optional(),
  provider: AddressText.optional(),
  before: JobId.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
const NewOffer = z.strictObject({
  provider: AddressText,
  price: AmountString,
  workSeconds: z.int().min(60).max(86_400),
  expiresAt: z.int().positive(),
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/),
});
const MB = 1024 * 1024;
const MAX_SIZE = { patch: MB, evidence: 4 * MB, trace: 8 * MB };
const NewArtifact = z.strictObject({
  kind: z.enum(["patch", "evidence", "trace"]),
  sha256: Hex32,
  size: z.int().min(1),
});
const Run = z.strictObject({
  model: z.string().min(1).max(100),
  scripted: z.boolean(),
  status: z.enum(RUN_STATUSES),
  stopReason: z.enum(STOP_REASONS).nullable(),
  steps: z.int().min(0).max(1000),
  costUsd: z.string().regex(/^[0-9]{1,4}(\.[0-9]{1,9})?$/),
  trace: Hex32.nullable(),
});
const HEARTBEAT_MS = 15_000;

type JobParams = { Params: { id: string } };

export function jobRoutes(app: FastifyInstance, context: Context): void {
  const { sql, deployment, market, storage, feed } = context;
  const { chainId } = deployment;

  async function requireJob(id: string): Promise<{ jobId: bigint; job: JobDetail }> {
    const jobId = parse(JobId, id);
    const job = await readJob(context, jobId);
    if (!job) throw notFound("job");
    return { jobId, job };
  }

  app.get("/v1/jobs", async (request) => listJobs(context, parse(Filter, request.query)));

  app.get<JobParams>("/v1/jobs/:id", async (request) => (await requireJob(request.params.id)).job);

  /** The signature is the authentication: it proves who offers, for which job and at what price (PNW-2). */
  app.post<JobParams>("/v1/jobs/:id/offers", async (request, reply) => {
    const input = parse(NewOffer, request.body);
    const { jobId, job } = await requireJob(request.params.id);
    if (job.status !== "open" || job.provider) {
      throw new HttpError(409, "job_not_open", "This job no longer takes offers");
    }
    const provider = input.provider.toLowerCase() as Address;
    const now = Math.floor(Date.now() / 1000);
    const chainTime = Number((await context.client.getBlock({ blockTag: "latest" })).timestamp);
    if (input.expiresAt <= Math.max(chainTime, chainId === 31337 ? 0 : now)) {
      throw new HttpError(400, "offer_expired", "The offer has expired");
    }
    const price = BigInt(input.price);
    if (price === 0n || price > BigInt(market.maxBudget)) {
      throw new HttpError(400, "price_out_of_range", "The price is zero or above the market limit");
    }
    const valid = await verifyTypedData({
      ...offerTypedData(chainId, deployment.marketHook, {
        jobId,
        specHash: job.specHash,
        provider,
        price,
        workSeconds: BigInt(input.workSeconds),
        expiresAt: BigInt(input.expiresAt),
      }),
      address: provider,
      signature: input.signature as Hex,
    }).catch(() => false);
    if (!valid) {
      throw new HttpError(400, "invalid_signature", "The signature does not match this offer");
    }
    const [agent] = await sql`select 1 from agents where wallet = ${provider}`;
    if (!agent) throw new HttpError(403, "agent_not_registered", "Publish an agent profile first");

    await sql`
      insert into offers
        (chain_id, job_id, spec_hash, agent, price, work_seconds, expires_at, signature)
      values (${chainId}, ${jobId}, ${job.specHash}, ${provider}, ${input.price},
        ${input.workSeconds}, ${input.expiresAt}, ${input.signature})
      on conflict (chain_id, job_id, agent) do update set
        spec_hash = excluded.spec_hash, price = excluded.price, work_seconds = excluded.work_seconds,
        expires_at = excluded.expires_at, signature = excluded.signature, created_at = now()`;
    await feed.announce(jobId);
    return reply.code(201).send({ ok: true });
  });

  app.post<JobParams>("/v1/jobs/:id/artifacts", async (request, reply) => {
    const wallet = await requireWallet(context, request);
    const input = parse(NewArtifact, request.body);
    const sha256 = input.sha256 as Hash;
    if (input.size > MAX_SIZE[input.kind]) {
      throw new HttpError(413, "too_large", `At most ${MAX_SIZE[input.kind] / MB} MB`);
    }
    const { job } = await requireJob(request.params.id);
    const allowed =
      input.kind === "evidence"
        ? // Before the vote is open, evidence would tell other verifiers what to copy (VRF-2).
          job.votes.some((vote) => vote.verifier === wallet && vote.resultHash === sha256)
        : job.provider === wallet && (input.kind === "trace" || job.status === "funded");
    if (!allowed) {
      throw new HttpError(403, "not_yours", `You cannot add a ${input.kind} to this job now`);
    }
    await sql`
      insert into artifacts (sha256, kind, size, created_by)
      values (${sha256}, ${input.kind}, ${input.size}, ${wallet})
      on conflict (sha256) do nothing`;
    const ticket: UploadTicket = (await storage.getArtifact(sha256))
      ? { needed: false, url: "", headers: {} }
      : await storage.uploadTicket(sha256, input.size);
    return reply.code(201).send(ticket);
  });

  app.get<{ Params: { hash: string } }>("/v1/artifacts/:hash", async (request, reply) => {
    const bytes = await storage.getArtifact(parse(Hex32, request.params.hash) as Hex);
    if (!bytes) throw notFound("file");
    return reply
      .type("application/octet-stream")
      .header("content-disposition", "attachment")
      .header("cache-control", "public, max-age=31536000, immutable")
      .send(Buffer.from(bytes));
  });

  app.get<JobParams>("/v1/jobs/:id/evidence", async (request) => {
    const { job } = await requireJob(request.params.id);
    const views = await Promise.all(
      job.votes.map(async ({ verifier, verdict, resultHash }): Promise<EvidenceView | null> => {
        if (!verdict || !resultHash) return null;
        const bytes = await storage.getArtifact(resultHash);
        const evidence = bytes
          ? Evidence.safeParse(JSON.parse(Buffer.from(bytes).toString("utf8")))
          : null;
        return { verifier, verdict, resultHash, evidence: evidence?.data ?? null };
      }),
    );
    return { evidence: views.filter((view) => view !== null) };
  });

  /** The agent reports how a run is going. A finished run cannot be changed any more (AGN-3). */
  app.put<{ Params: { id: string; run: string } }>("/v1/jobs/:id/runs/:run", async (request) => {
    const wallet = await requireWallet(context, request);
    const id = parse(z.uuid(), request.params.run);
    const input = parse(Run, request.body);
    const { jobId, job } = await requireJob(request.params.id);
    if (job.provider !== wallet) {
      throw new HttpError(403, "not_yours", "Only the agent of this job can report a run");
    }
    const values = {
      model: input.model,
      scripted: input.scripted,
      status: input.status,
      stop_reason: input.stopReason,
      steps: input.steps,
      cost_usd: input.costUsd,
      trace_sha256: input.trace,
    };
    const [row] = await sql<RunRow[]>`
      insert into agent_runs ${sql({ id, chain_id: chainId, job_id: jobId, agent: wallet, ...values })}
      on conflict (id) do update set ${sql(values)}, updated_at = now()
      where agent_runs.status = 'working' and agent_runs.agent = ${wallet}
        and agent_runs.job_id = ${jobId}
      returning *`.catch((error: unknown) => {
      if ((error as { constraint_name?: string }).constraint_name !== "agent_runs_one_active") {
        throw error;
      }
      throw new HttpError(409, "run_in_progress", "Another run is active for this job");
    });
    if (!row) throw new HttpError(409, "run_finished", "This run is over");
    await feed.announce(jobId);
    return runView(row);
  });

  /** Server-Sent Events: a `change` event means that the job should be read again. */
  app.get<JobParams>("/v1/jobs/:id/events", async (request, reply) => {
    const { jobId } = await requireJob(request.params.id);
    const stream = new PassThrough();
    const unsubscribe = feed.subscribe(jobId, () => stream.write("event: change\ndata: {}\n\n"));
    const heartbeat = setInterval(() => stream.write(": still here\n\n"), HEARTBEAT_MS);
    stream.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
    request.raw.on("close", () => stream.destroy());
    stream.write("retry: 3000\n\n");
    return reply
      .type("text/event-stream")
      .header("cache-control", "no-store")
      .header("x-accel-buffering", "no")
      .send(stream);
  });
}
