import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import type { PreflightResult, TaskSpec } from "@payonpass/shared";

const ROOT = resolve(import.meta.dirname, "../../..");
/** Settings the runner may see. It handles files of strangers, so it gets none of ours. */
const PASSED_ON = [
  "PATH",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "PAYONPASS_RUNTIME",
];
const MAX_OUTPUT = 32 * 1024 * 1024;

export type RunnerProblem = "spec" | "environment" | "infrastructure" | "patch";

/** `spec` and `environment` are for the client to fix. `infrastructure` is our problem and worth a retry. */
export class RunnerError extends Error {
  readonly kind: RunnerProblem;

  constructor(kind: RunnerProblem, message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface Snapshot {
  bytes: Uint8Array;
  sha256: string;
  files: number;
}

export interface Discovery {
  tests: { name: string; status: "passed" | "failed" | "skipped" }[];
  brokenFiles: boolean;
  hasReport: boolean;
  timedOut: boolean;
  log: string;
}

export interface RunnerOptions {
  /** The Python that has the packages of requirements.txt. */
  python: string;
  /** Local clone to read repos from instead of GitHub. Only allowed on the local chain. */
  mirror?: string | undefined;
  /** Stops a running job when the server shuts down. */
  signal?: AbortSignal;
}

/** Starts the Python runner, which starts the sandbox. Repo code never runs in this process. */
export class Runner {
  readonly #options: RunnerOptions;

  constructor(options: RunnerOptions) {
    this.#options = options;
  }

  snapshot(repo: Pick<TaskSpec["repo"], "url" | "baseCommit" | "subdir">): Promise<Snapshot> {
    return this.#inFolder(async (folder) => {
      const output = resolve(folder, "snapshot.tar");
      const { mirror } = this.#options;
      const result = await this.#run<{ sha256: string; files: number }>(
        [
          "snapshot",
          `--url=${repo.url}`,
          `--commit=${repo.baseCommit}`,
          `--subdir=${repo.subdir}`,
          `--output=${output}`,
          ...(mirror ? [`--mirror=${mirror}`] : []),
        ],
        10 * 60,
      );
      return { ...result, bytes: await readFile(output) };
    });
  }

  /** Runs the test command once and lists the tests it reports. */
  discover(
    draft: Pick<TaskSpec, "environment"> & { tests: { command: string } },
    snapshot: Uint8Array,
  ): Promise<Discovery> {
    return this.#inFolder(async (folder) => {
      const files = await this.#write(folder, { "draft.json": draft, "base.tar": snapshot });
      return this.#run<Discovery>(
        ["discover", `--draft=${files["draft.json"]}`, `--snapshot=${files["base.tar"]}`],
        20 * 60,
      );
    });
  }

  preflight(spec: TaskSpec, snapshot: Uint8Array): Promise<PreflightResult> {
    return this.#inFolder(async (folder) => {
      const files = await this.#write(folder, { "spec.json": spec, "base.tar": snapshot });
      return this.#run<PreflightResult>(
        ["preflight", `--spec=${files["spec.json"]}`, `--snapshot=${files["base.tar"]}`],
        60 * 60,
      );
    });
  }

  async #inFolder<T>(work: (folder: string) => Promise<T>): Promise<T> {
    const folder = await mkdtemp(resolve(tmpdir(), "payonpass-api-"));
    try {
      return await work(folder);
    } finally {
      await rm(folder, { recursive: true, force: true }).catch(() => {});
    }
  }

  async #write<K extends string>(
    folder: string,
    files: Record<K, unknown>,
  ): Promise<Record<K, string>> {
    const paths = {} as Record<K, string>;
    for (const name of Object.keys(files) as K[]) {
      const content = files[name];
      paths[name] = resolve(folder, name);
      await writeFile(
        paths[name],
        content instanceof Uint8Array ? content : JSON.stringify(content),
      );
    }
    return paths;
  }

  async #run<T>(args: string[], timeoutSeconds: number): Promise<T> {
    const { code, output } = await this.#spawn(args, timeoutSeconds);
    let answer: unknown;
    try {
      answer = JSON.parse(output);
    } catch {
      throw new RunnerError("infrastructure", `the runner stopped with code ${code} and no answer`);
    }
    if (code === 0) return answer as T;
    const { error } = answer as { error?: { kind: RunnerProblem; message: string } };
    throw new RunnerError(error?.kind ?? "infrastructure", error?.message ?? `code ${code}`);
  }

  #spawn(args: string[], timeoutSeconds: number): Promise<{ code: number | null; output: string }> {
    return new Promise((done, fail) => {
      const env: NodeJS.ProcessEnv = { PYTHONPATH: resolve(ROOT, "runner"), PYTHONUTF8: "1" };
      for (const name of PASSED_ON) if (process.env[name]) env[name] = process.env[name];
      const child = spawn(this.#options.python, ["-m", "payonpass_runner", ...args], {
        env,
        stdio: ["ignore", "pipe", "ignore"],
        timeout: timeoutSeconds * 1000,
        ...(this.#options.signal ? { signal: this.#options.signal } : {}),
      });
      const chunks: Buffer[] = [];
      let size = 0;
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_OUTPUT) child.kill();
        else chunks.push(chunk);
      });
      child.on("error", (error) => {
        fail(new RunnerError("infrastructure", `the runner did not start: ${error.message}`));
      });
      child.on("close", (code) => done({ code, output: Buffer.concat(chunks).toString("utf8") }));
    });
  }
}
