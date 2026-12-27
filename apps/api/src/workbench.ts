import {
  canonicalJson,
  DEFAULT_IMAGE,
  RUNNER_IMAGES,
  type TaskSpec,
  type Hex32,
} from "@payonpass/shared";
import type { Database } from "@payonpass/shared/db";
import type { Logger } from "@payonpass/shared/node";

import { type Runner, RunnerError, type Snapshot } from "./runner.ts";
import type { Storage } from "./storage.ts";

/** How many repos are worked on at the same time. Each one starts a container with up to 4 CPUs. */
const WORKERS = 2;

/** Settings used to list the tests of a repo before the client has chosen any. */
export const DISCOVERY = {
  environment: {
    image: DEFAULT_IMAGE,
    imageDigest: RUNNER_IMAGES[DEFAULT_IMAGE].digest,
    packageManager: "npm",
    timeoutSeconds: 300,
    cpu: 2,
    memoryMb: 2048,
    network: false,
  },
  tests: { command: "npx vitest run" },
} as const;

interface SnapshotRow {
  id: string;
  url: string;
  commit: string;
  subdir: string;
  created_by: string;
}

interface SpecRow {
  spec_hash: Hex32;
  spec: string;
  created_by: string;
}

/**
 * Takes snapshots and runs preflights in the background, a few at a time. The queue is in the database, so work
 * that was interrupted by a restart is done again.
 */
export class Workbench {
  readonly #sql: Database;
  readonly #storage: Storage;
  readonly #runner: Runner;
  readonly #log: Logger;
  readonly #active = new Set<Promise<void>>();
  #stopped = false;
  /** Something was added while every worker was busy, or about to stop. */
  #more = false;

  constructor(options: { sql: Database; storage: Storage; runner: Runner; log: Logger }) {
    this.#sql = options.sql;
    this.#storage = options.storage;
    this.#runner = options.runner;
    this.#log = options.log;
  }

  /** Puts interrupted work back in the queue and starts. */
  async start(): Promise<void> {
    await this.#sql`update repo_snapshots set status = 'queued' where status = 'running'`;
    await this.#sql`
      update task_specs set preflight_status = 'queued' where preflight_status = 'running'`;
    this.kick();
  }

  /** Call after adding something to the queue. */
  kick(): void {
    if (this.#stopped) return;
    if (this.#active.size >= WORKERS) {
      this.#more = true;
      return;
    }
    const worker: Promise<void> = this.#work()
      .catch((error: unknown) => this.#log.error({ err: error }, "a worker stopped"))
      .finally(() => {
        this.#active.delete(worker);
        if (!this.#more) return;
        this.#more = false;
        this.kick();
      });
    this.#active.add(worker);
  }

  /** Waits for the current work. Whatever the runner was doing when it was told to stop is queued again. */
  async stop(): Promise<void> {
    this.#stopped = true;
    await Promise.all(this.#active);
  }

  async #work(): Promise<void> {
    while (!this.#stopped) {
      const [snapshot] = await this.#sql<SnapshotRow[]>`
        update repo_snapshots set status = 'running' where id = (
          select id from repo_snapshots where status = 'queued'
          order by created_at limit 1 for update skip locked
        ) returning id, url, commit, subdir, created_by`;
      if (snapshot) {
        await this.#takeSnapshot(snapshot);
        continue;
      }
      const [spec] = await this.#sql<SpecRow[]>`
        update task_specs set preflight_status = 'running' where spec_hash = (
          select spec_hash from task_specs where preflight_status = 'queued'
          order by created_at limit 1 for update skip locked
        ) returning spec_hash, spec, created_by`;
      if (!spec) return;
      await this.#preflight(spec);
    }
  }

  async #takeSnapshot(row: SnapshotRow): Promise<void> {
    try {
      const snapshot = await this.#runner.snapshot({
        url: row.url,
        baseCommit: row.commit,
        subdir: row.subdir,
      });
      const found = await this.#runner.discover(DISCOVERY, snapshot.bytes);
      if (!found.hasReport) {
        const reason = found.timedOut ? "They did not finish in time." : found.log.slice(-1500);
        throw new RunnerError("spec", `\`${DISCOVERY.tests.command}\` gave no report. ${reason}`);
      }
      await this.#store(snapshot, row.created_by);
      await this.#sql`
        update repo_snapshots set status = 'ready', sha256 = ${snapshot.sha256},
          files = ${snapshot.files}, error = null,
          tests = ${this.#sql.json({ list: found.tests, incomplete: found.brokenFiles })}
        where id = ${row.id}`;
    } catch (error) {
      if (this.#stopped) return;
      await this.#sql`
        update repo_snapshots set status = 'failed', error = ${this.#explain(error)}
        where id = ${row.id}`;
    }
  }

  async #preflight(row: SpecRow): Promise<void> {
    const spec = JSON.parse(row.spec) as TaskSpec;
    try {
      const result = await this.#runner.preflight(spec, await this.#snapshotOf(spec, row));
      await this.#storage.putSpec(row.spec_hash, canonicalJson(spec));
      await this.#sql`
        update task_specs set preflight_status = ${result.ok ? "passed" : "failed"},
          preflight = ${this.#sql.json({ result })} where spec_hash = ${row.spec_hash}`;
    } catch (error) {
      if (this.#stopped) return;
      await this.#sql`
        update task_specs set preflight_status = 'error',
          preflight = ${this.#sql.json({ error: this.#explain(error) })}
        where spec_hash = ${row.spec_hash}`;
    }
  }

  /** The files the specification was written for. Read again from the repo if we do not have them. */
  async #snapshotOf(spec: TaskSpec, row: SpecRow): Promise<Uint8Array> {
    const wanted = spec.repo.snapshotSha256;
    const stored = await this.#storage.getArtifact(`0x${wanted}`);
    if (stored) return stored;
    const snapshot = await this.#runner.snapshot(spec.repo);
    if (snapshot.sha256 !== wanted) {
      throw new RunnerError("spec", "snapshotSha256 does not match the files of baseCommit");
    }
    await this.#store(snapshot, row.created_by);
    return snapshot.bytes;
  }

  async #store(snapshot: Snapshot, createdBy: string): Promise<void> {
    const sha256 = await this.#storage.putArtifact(snapshot.bytes);
    await this.#sql`
      insert into artifacts (sha256, kind, size, created_by)
      values (${sha256}, 'snapshot', ${snapshot.bytes.length}, ${createdBy})
      on conflict (sha256) do nothing`;
  }

  #explain(error: unknown): string {
    if (error instanceof RunnerError && error.kind !== "infrastructure") return error.message;
    this.#log.error({ err: error }, "the runner has a problem");
    return "The test runner is not available right now. Try again in a few minutes.";
  }
}
