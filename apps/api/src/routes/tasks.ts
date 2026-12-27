import {
  canonicalJson,
  type Hex32,
  Hex32 as Hash,
  type PreflightResult,
  type PreflightStatus,
  RUNNER_IMAGES,
  type SnapshotView,
  specHashOf,
  TaskSpec,
  type TaskSpecView,
} from "@payonpass/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { requireWallet } from "../auth.ts";
import type { Context } from "../context.ts";
import { HttpError, notFound, parse } from "../errors.ts";

const Repo = TaskSpec.shape.repo.omit({ snapshotSha256: true });

interface SnapshotRow {
  id: string;
  status: SnapshotView["status"];
  sha256: string | null;
  files: number | null;
  tests: { list: NonNullable<SnapshotView["tests"]>; incomplete: boolean } | null;
  error: string | null;
}

interface SpecRow {
  spec_hash: Hex32;
  spec: string;
  preflight_status: PreflightStatus;
  preflight: { result?: PreflightResult; error?: string } | null;
}

export function taskRoutes(app: FastifyInstance, context: Context): void {
  const { sql, workbench } = context;
  // These start containers.
  const heavy = { config: { rateLimit: { max: Math.ceil(context.rateLimit / 10) } } };

  app.post("/v1/repo-snapshots", heavy, async (request, reply) => {
    const wallet = await requireWallet(context, request);
    const repo = parse(Repo, request.body);
    const [row] = await sql<SnapshotRow[]>`
      insert into repo_snapshots (url, commit, subdir, status, created_by)
      values (${repo.url}, ${repo.baseCommit}, ${repo.subdir}, 'queued', ${wallet})
      on conflict (url, commit, subdir) do update set
        -- A failed attempt can be repeated. Anything else is still good, a commit never changes.
        status = case when repo_snapshots.status = 'failed' then 'queued' else repo_snapshots.status end
      returning *`;
    workbench.kick();
    return reply.code(202).send(snapshotView(row as SnapshotRow));
  });

  app.get<{ Params: { id: string } }>("/v1/repo-snapshots/:id", async (request) => {
    const id = parse(z.uuid(), request.params.id);
    const [row] = await sql<SnapshotRow[]>`select * from repo_snapshots where id = ${id}`;
    if (!row) throw notFound("snapshot");
    return snapshotView(row);
  });

  app.post("/v1/task-specs", heavy, async (request, reply) => {
    const wallet = await requireWallet(context, request);
    const { spec } = parse(z.strictObject({ spec: TaskSpec }), request.body);
    // A digest that is not on the list could disappear, and the job with it (docs/decisions/0004).
    if (spec.environment.imageDigest !== RUNNER_IMAGES[spec.environment.image].digest) {
      throw new HttpError(400, "invalid_request", "This image version is not on the official list");
    }
    const specHash = specHashOf(spec);
    const [row] = await sql<SpecRow[]>`
      insert into task_specs (spec_hash, spec, preflight_status, created_by)
      values (${specHash}, ${canonicalJson(spec)}, 'queued', ${wallet})
      on conflict (spec_hash) do update set
        -- Only a problem on our side is worth another try. The result for a task does not change.
        preflight_status = case when task_specs.preflight_status = 'error' then 'queued'
          else task_specs.preflight_status end
      returning *`;
    workbench.kick();
    return reply.code(202).send(specView(row as SpecRow));
  });

  app.get<{ Params: { hash: string } }>("/v1/task-specs/:hash", async (request) => {
    const hash = parse(Hash, request.params.hash);
    const [row] = await sql<SpecRow[]>`select * from task_specs where spec_hash = ${hash}`;
    if (!row) throw notFound("task");
    return specView(row);
  });
}

function snapshotView(row: SnapshotRow): SnapshotView {
  return {
    id: row.id,
    status: row.status,
    sha256: row.sha256,
    files: row.files,
    tests: row.tests?.list ?? null,
    incomplete: row.tests?.incomplete ?? false,
    error: row.status === "failed" ? row.error : null,
  };
}

function specView(row: SpecRow): TaskSpecView {
  return {
    specHash: row.spec_hash,
    spec: JSON.parse(row.spec) as TaskSpec,
    preflight: {
      status: row.preflight_status,
      result: row.preflight?.result ?? null,
      error: row.preflight_status === "error" ? (row.preflight?.error ?? null) : null,
    },
  };
}
