// The whole market on one machine: a chain, a database, storage, and every service as a process of its own.
// Used by `make dev` and by the end-to-end tests. Everything is thrown away when it stops.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { resolve } from "node:path";

import {
  LOCAL_ACCOUNTS,
  localAccount,
  startChain,
  startDatabase,
  startStorage,
} from "../../packages/shared/testing/index.ts";
import { isWindows, python, root } from "./run.mjs";

const node = process.execPath;
const PASSED_ON = ["PATH", "Path", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME"];
const PASSED_ON_TO_DOCKER = ["USERPROFILE", "DOCKER_HOST", "DOCKER_CONTEXT", "PROGRAMDATA"];

/** Ports in the order of `ports()` below, starting at `firstPort`. */
export function ports(firstPort) {
  const [web, api, llm, chain, database, storage] = Array.from(
    { length: 6 },
    (_, i) => firstPort + i,
  );
  return { web, api, llm, chain, database, storage };
}

/**
 * @param {{
 *   name: string,
 *   firstPort: number,
 *   web: "dev" | "start" | null,
 *   llm?: { groqKey?: string, model?: string, jobLimit?: string, dayLimit?: string },
 *   onOutput: (name: string, line: string) => void,
 *   onExit: (name: string, code: number | null) => void,
 * }} options
 */
export async function startStack({ name, firstPort, web, llm = {}, onOutput, onExit }) {
  const port = ports(firstPort);
  // The other ports may still be held by containers of a run that was killed. Those are replaced below.
  await Promise.all([port.web, port.api, port.llm].map(requireFreePort));

  const [chain, database, storage] = await startTogether([
    startChain({ name, verifiers: [LOCAL_ACCOUNTS.verifier], blockTime: 1, port: port.chain }),
    startDatabase({ name, port: port.database }),
    startStorage({ name, port: port.storage }),
  ]);

  const state = resolve(root, `.payonpass/${name}`);
  rmSync(state, { recursive: true, force: true });
  mkdirSync(state, { recursive: true });

  const privateKey = (role) =>
    `0x${Buffer.from(localAccount(role).getHdKey().privateKey).toString("hex")}`;
  const secret = randomBytes(32).toString("hex");
  const onChain = {
    PAYONPASS_DEPLOYMENT: chain.deploymentFile,
    PAYONPASS_RPC_URL: chain.rpcUrl,
  };
  const apiUrl = `http://127.0.0.1:${port.api}`;
  const viaApi = {
    PAYONPASS_API_URL: apiUrl,
    PAYONPASS_WEB_ORIGIN: `http://localhost:${port.web}`,
    PAYONPASS_STORAGE_URL: `${storage.endpoint}/payonpass`,
    PAYONPASS_STATE_DIR: state,
    PAYONPASS_POLL_SECONDS: "1",
    PYTHONPATH: ["runner", "packages/shared/python", "verifier", "agent"]
      .map((folder) => resolve(root, folder))
      .join(isWindows ? ";" : ":"),
    PYTHONUTF8: "1",
  };
  const withDocker = pick(PASSED_ON_TO_DOCKER);
  const scripted = !llm.groqKey;

  // Every process gets its own secrets and nobody else's.
  const services = {
    indexer: [
      [node, "services/indexer/src/main.ts"],
      { ...onChain, DATABASE_URL: database.url, PAYONPASS_POLL_MS: "500" },
    ],
    keeper: [
      [node, "services/keeper/src/main.ts"],
      {
        ...onChain,
        DATABASE_URL: database.url,
        PAYONPASS_KEEPER_KEY: privateKey("keeper"),
        PAYONPASS_POLL_MS: "500",
      },
    ],
    api: [
      [node, "apps/api/src/main.ts"],
      {
        ...onChain,
        ...withDocker,
        DATABASE_URL: database.url,
        PAYONPASS_API_PORT: String(port.api),
        PAYONPASS_WEB_ORIGIN: viaApi.PAYONPASS_WEB_ORIGIN,
        PAYONPASS_S3_ENDPOINT: storage.endpoint,
        PAYONPASS_S3_ACCESS_KEY_ID: storage.accessKeyId,
        PAYONPASS_S3_SECRET_ACCESS_KEY: storage.secretAccessKey,
        // The sample tasks point at a commit of this repo, which is right here.
        PAYONPASS_REPO_MIRROR: root,
        PAYONPASS_RATE_LIMIT: "3000",
      },
    ],
    verifier: [
      [python, "-m", "payonpass_verifier"],
      { ...onChain, ...viaApi, ...withDocker, PAYONPASS_VERIFIER_KEY: privateKey("verifier") },
    ],
    "llm-proxy": [
      [python, "-m", "payonpass_agent.proxy"],
      {
        PYTHONPATH: viaApi.PYTHONPATH,
        PYTHONUTF8: "1",
        // The bill of a real provider goes on after a restart, so its ledger is kept.
        PAYONPASS_STATE_DIR: scripted ? state : resolve(root, ".payonpass/llm"),
        PAYONPASS_LLM_PORT: String(port.llm),
        PAYONPASS_LLM_SECRET: secret,
        PAYONPASS_LLM_PROVIDER: scripted ? "scripted" : "groq",
        ...(llm.groqKey ? { GROQ_API_KEY: llm.groqKey } : {}),
        ...(llm.model ? { PAYONPASS_LLM_MODEL: llm.model } : {}),
        ...(llm.jobLimit ? { PAYONPASS_LLM_JOB_LIMIT_USD: llm.jobLimit } : {}),
        ...(llm.dayLimit ? { PAYONPASS_LLM_DAY_LIMIT_USD: llm.dayLimit } : {}),
      },
    ],
    agent: [
      [python, "-m", "payonpass_agent"],
      {
        ...onChain,
        ...viaApi,
        ...withDocker,
        PAYONPASS_AGENT_KEY: privateKey("agent"),
        PAYONPASS_LLM_SECRET: secret,
        PAYONPASS_LLM_PROXY_URL: `http://127.0.0.1:${port.llm}`,
      },
    ],
    "careless-agent": [[node, "e2e/careless-agent.ts"], { ...onChain, ...viaApi }],
    ...(web
      ? {
          web: [
            [
              node,
              "node_modules/next/dist/bin/next",
              web,
              "--port",
              String(port.web),
              "--hostname",
              "localhost",
            ],
            webEnvironment(firstPort),
            resolve(root, "apps/web"),
          ],
        }
      : {}),
  };

  const processes = new Processes(onOutput, onExit);
  for (const [service, [command, env, cwd]] of Object.entries(services)) {
    processes.start(service, command, { ...pick(PASSED_ON), LOG_LEVEL: "info", ...env }, cwd);
  }
  let storesStopped;
  const stopStores = () => (storesStopped ??= Promise.all([database.stop(), storage.stop()]));
  let stopping;
  return {
    port,
    chain,
    scripted,
    webUrl: viaApi.PAYONPASS_WEB_ORIGIN,
    apiUrl,
    /**
     * Kills every service, the database and the storage. The chain goes on, like a public one would.
     *
     * @param {{ keep?: string[] }} options services that stay up for now
     */
    async killServices({ keep = [] } = {}) {
      await processes.stop(keep);
      await stopStores();
    },
    stop() {
      stopping ??= processes
        .stop()
        .then(() => Promise.all([chain.stop(), stopStores()]))
        .then(() => {});
      return stopping;
    },
  };
}

/**
 * Like `Promise.all`, but stops the others when one of them does not start.
 *
 * @template {{ stop: () => Promise<void> }[] | []} T
 * @param {{ [K in keyof T]: Promise<T[K]> }} parts
 * @returns {Promise<T>}
 */
async function startTogether(parts) {
  const results = await Promise.allSettled(parts);
  const failed = results.find((result) => result.status === "rejected");
  if (!failed) return results.map((result) => result.value);
  await Promise.all(results.map((result) => result.status === "fulfilled" && result.value.stop()));
  throw failed.reason;
}

/** Next.js writes these into the pages when it builds them. */
export function webEnvironment(firstPort) {
  const port = ports(firstPort);
  return {
    NEXT_PUBLIC_API_URL: `http://localhost:${port.api}`,
    NEXT_PUBLIC_LOCAL_RPC_URL: `http://127.0.0.1:${port.chain}`,
    NEXT_TELEMETRY_DISABLED: "1",
  };
}

/** Waits until a page or the API answers. */
export async function waitForUrl(url, seconds = 90) {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const ok = await fetch(url).then(
      (answer) => answer.ok,
      () => false,
    );
    if (ok) return;
    if (Date.now() > end) throw new Error(`${url} did not answer within ${seconds} seconds`);
    await new Promise((done) => setTimeout(done, 250));
  }
}

class Processes {
  #running = new Map();
  #onOutput;
  #onExit;

  constructor(onOutput, onExit) {
    this.#onOutput = onOutput;
    this.#onExit = onExit;
  }

  start(name, [command, ...args], env, cwd = root) {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // A group of its own, so that everything it started can be stopped with it.
      detached: !isWindows,
      windowsHide: true,
    });
    const ended = new Promise((done) => child.once("close", done));
    for (const stream of [child.stdout, child.stderr]) {
      let rest = "";
      stream.setEncoding("utf8").on("data", (chunk) => {
        const lines = (rest + chunk).split(/\r?\n/);
        rest = lines.pop() ?? "";
        if (!this.#running.has(name)) return;
        for (const line of lines) if (line.trim()) this.#onOutput(name, line);
      });
    }
    child.once("error", (error) => this.#onOutput(name, error.message));
    child.once("close", (code) => {
      if (this.#running.delete(name)) this.#onExit(name, code);
    });
    this.#running.set(name, { child, ended });
  }

  /** Stops everything except the services in `keep`. */
  async stop(keep = []) {
    const targets = [...this.#running].filter(([name]) => !keep.includes(name));
    // Nobody has to hear how the last ones complain that the first ones are gone.
    for (const [name] of targets) this.#running.delete(name);
    for (const [, { child }] of targets) stopTree(child);
    await Promise.all(targets.map(([, { ended }]) => ended));
  }
}

function stopTree(child) {
  if (child.exitCode !== null || child.pid === undefined) return;
  if (isWindows) {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // It ended in between.
  }
}

function pick(names) {
  return Object.fromEntries(
    names.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
  );
}

function requireFreePort(port) {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once("error", () =>
      fail(new Error(`Port ${port} is in use. Is another copy of the market running?`)),
    );
    server.listen(port, "127.0.0.1", () => server.close(() => done()));
  });
}
