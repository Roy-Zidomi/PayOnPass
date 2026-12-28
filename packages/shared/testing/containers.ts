import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

import postgres from "postgres";
import { createPublicClient, http } from "viem";

import type { Address } from "../src/hex.ts";
import { type Deployment, readDeployment } from "../src/node/config.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const IMAGES = JSON.parse(readFileSync(resolve(ROOT, "scripts/lib/images.json"), "utf8")) as Record<
  "foundry" | "postgres" | "storage",
  string
>;

const execute = promisify(execFile);

async function docker(...args: string[]): Promise<string> {
  try {
    const { stdout } = await execute("docker", args, { maxBuffer: 16 * 1024 * 1024 });
    return stdout.trim();
  } catch (error) {
    const { stderr = "", stdout = "" } = error as { stderr?: string; stdout?: string };
    const output = (stderr || stdout).trim().slice(-2000);
    throw new Error(`docker ${args[0]} failed: ${output}`, { cause: error });
  }
}

export interface Container {
  name: string;
  /** Host port of the service. Only reachable from this machine. */
  port: number;
  stop(): Promise<void>;
}

interface ContainerOptions {
  name: string;
  image: string;
  containerPort: number;
  /** Fixed host port. Left out, Docker picks a free one. */
  port?: number | undefined;
  env?: Record<string, string>;
  flags?: string[];
  command?: string[];
}

async function startContainer(options: ContainerOptions): Promise<Container> {
  const name = `payonpass-${options.name}`;
  // One left over from a run that was killed.
  await docker("rm", "--force", name).catch(() => "");
  await docker(
    "run",
    "--detach",
    "--rm",
    "--name",
    name,
    "--label",
    "payonpass=stack",
    "--publish",
    `127.0.0.1:${options.port ?? ""}:${options.containerPort}`,
    ...Object.entries(options.env ?? {}).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
    ...(options.flags ?? []),
    options.image,
    ...(options.command ?? []),
  );
  const mapping = await docker("port", name, String(options.containerPort));
  const port = Number(mapping.split("\n")[0]?.split(":").at(-1));
  return { name, port, stop: () => docker("rm", "--force", name).then(() => {}) };
}

async function waitFor(what: string, check: () => Promise<unknown>, seconds = 60): Promise<void> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() > end) throw new Error(`${what} did not start`, { cause: error });
      await sleep(150);
    }
  }
}

export interface LocalChain {
  rpcUrl: string;
  deployment: Deployment;
  deploymentFile: string;
  stop(): Promise<void>;
}

export interface ChainOptions {
  name: string;
  verifiers: readonly Address[];
  /** Mine a block every so many seconds. Left out, only when there is a transaction. */
  blockTime?: number;
  port?: number;
}

/** Starts Anvil and deploys the market with the real deploy script. */
export async function startChain(options: ChainOptions): Promise<LocalChain> {
  const container = await startContainer({
    name: `${options.name}-chain`,
    image: IMAGES.foundry,
    containerPort: 8545,
    port: options.port,
    flags: ["--entrypoint", "anvil"],
    command: [
      "--host",
      "0.0.0.0",
      "--chain-id",
      "31337",
      // Makes "safe" and "finalized" trail the newest block by one and two blocks instead of 32 and 64.
      "--slots-in-an-epoch",
      "1",
      ...(options.blockTime ? ["--block-time", String(options.blockTime)] : []),
    ],
  });
  try {
    const rpcUrl = `http://127.0.0.1:${container.port}`;
    const client = createPublicClient({ transport: http(rpcUrl, { retryCount: 0 }) });
    await waitFor("the local chain", () => client.getChainId());
    const [deployer] = await client
      .request({ method: "eth_accounts" } as never)
      .then((accounts) => accounts as Address[]);
    if (!deployer) throw new Error("Anvil has no accounts");

    const cache = resolve(ROOT, ".payonpass/foundry");
    mkdirSync(cache, { recursive: true });
    if (!existsSync(resolve(ROOT, "contracts/lib"))) {
      throw new Error("The contract libraries are missing. Run `make setup` first.");
    }
    const user = process.getuid ? `${process.getuid()}:${process.getgid?.() ?? 0}` : "root";
    await docker(
      "run",
      "--rm",
      "--network",
      `container:${container.name}`,
      "--user",
      user,
      "--volume",
      `${resolve(ROOT, "contracts")}:/repo/contracts`,
      "--volume",
      `${cache}:/cache`,
      ...Object.entries({
        HOME: "/cache",
        XDG_DATA_HOME: "/cache",
        FOUNDRY_BROADCAST: "/tmp/broadcast",
        PAYONPASS_VERIFIERS: options.verifiers.join(","),
        PAYONPASS_DEPLOYMENT_NAME: options.name,
      }).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
      // Forge keeps the state of a running deployment here and refuses a second one next to it. Every chain
      // gets its own, so that test suites can start at the same time.
      "--tmpfs",
      "/repo/contracts/cache/Deploy.s.sol:mode=1777",
      "--workdir",
      "/repo/contracts",
      "--entrypoint",
      "forge",
      IMAGES.foundry,
      "script",
      "script/Deploy.s.sol",
      "--rpc-url",
      "http://127.0.0.1:8545",
      "--unlocked",
      "--sender",
      deployer,
      "--broadcast",
    );
    const deploymentFile = resolve(ROOT, `contracts/deployments/${options.name}.json`);
    return {
      rpcUrl,
      deployment: readDeployment(deploymentFile),
      deploymentFile,
      stop: () => container.stop(),
    };
  } catch (error) {
    await container.stop();
    throw error;
  }
}

export interface LocalDatabase {
  url: string;
  stop(): Promise<void>;
}

/** Starts PostgreSQL with its data in memory. */
export async function startDatabase(options: {
  name: string;
  port?: number;
}): Promise<LocalDatabase> {
  const password = randomBytes(12).toString("hex");
  const container = await startContainer({
    name: `${options.name}-database`,
    image: IMAGES.postgres,
    containerPort: 5432,
    port: options.port,
    env: { POSTGRES_USER: "payonpass", POSTGRES_PASSWORD: password },
    flags: ["--tmpfs", "/var/lib/postgresql"],
    command: ["-c", "fsync=off", "-c", "full_page_writes=off"],
  });
  const url = `postgres://payonpass:${password}@127.0.0.1:${container.port}/payonpass`;
  await waitFor("PostgreSQL", async () => {
    const sql = postgres(url, { max: 1, connect_timeout: 2, onnotice: () => {} });
    try {
      await sql`select 1`;
    } finally {
      await sql.end({ timeout: 1 });
    }
  }).catch(async (error: unknown) => {
    await container.stop();
    throw error;
  });
  return { url, stop: () => container.stop() };
}

export interface LocalStorage {
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  stop(): Promise<void>;
}

/** Starts S3 compatible storage with its data in memory. */
export async function startStorage(options: {
  name: string;
  port?: number;
}): Promise<LocalStorage> {
  const accessKeyId = `local-${randomBytes(6).toString("hex")}`;
  const secretAccessKey = randomBytes(20).toString("hex");
  const container = await startContainer({
    name: `${options.name}-storage`,
    image: IMAGES.storage,
    containerPort: 9000,
    port: options.port,
    env: { MINIO_ROOT_USER: accessKeyId, MINIO_ROOT_PASSWORD: secretAccessKey },
    flags: ["--tmpfs", "/data"],
    command: ["server", "/data"],
  });
  const endpoint = `http://127.0.0.1:${container.port}`;
  await waitFor("the storage", async () => {
    const answer = await fetch(`${endpoint}/minio/health/ready`);
    if (!answer.ok) throw new Error(`status ${answer.status}`);
  }).catch(async (error: unknown) => {
    await container.stop();
    throw error;
  });
  return { endpoint, accessKeyId, secretAccessKey, stop: () => container.stop() };
}
