import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { LOCAL_CHAIN_ID } from "@payonpass/shared";
import { connectDatabase, migrate } from "@payonpass/shared/db";
import {
  connectChain,
  createLogger,
  env,
  envOr,
  readDeployment,
  repeat,
  shutdownSignal,
} from "@payonpass/shared/node";

import { buildApp } from "./app.ts";
import { JobFeed } from "./feed.ts";
import { readMarket } from "./market.ts";
import { Runner } from "./runner.ts";
import { Storage } from "./storage.ts";
import { Workbench } from "./workbench.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const log = createLogger("api");
const signal = shutdownSignal();
const deployment = readDeployment(env("PAYONPASS_DEPLOYMENT"));
const local = deployment.chainId === LOCAL_CHAIN_ID;
const client = await connectChain(env("PAYONPASS_RPC_URL"), deployment);
const sql = connectDatabase(env("DATABASE_URL"));
await migrate(sql);

const storage = new Storage({
  endpoint: env("PAYONPASS_S3_ENDPOINT"),
  region: envOr("PAYONPASS_S3_REGION", "us-east-1"),
  bucket: envOr("PAYONPASS_S3_BUCKET", "payonpass"),
  accessKeyId: env("PAYONPASS_S3_ACCESS_KEY_ID"),
  secretAccessKey: env("PAYONPASS_S3_SECRET_ACCESS_KEY"),
});
if (local) await storage.createPublicBucket();

const mirror = process.env.PAYONPASS_REPO_MIRROR;
if (mirror && !local) throw new Error("PAYONPASS_REPO_MIRROR is only for the local chain");
const venv = resolve(
  ROOT,
  process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python",
);
const runner = new Runner({
  python: envOr("PAYONPASS_PYTHON", existsSync(venv) ? venv : "python3"),
  mirror: mirror || undefined,
  signal,
});
const workbench = new Workbench({ sql, storage, runner, log });
const feed = new JobFeed(sql);
await feed.start();

const app = await buildApp({
  sql,
  client,
  deployment,
  market: await readMarket(client, deployment),
  storage,
  workbench,
  feed,
  log,
  webOrigin: envOr("PAYONPASS_WEB_ORIGIN", "http://localhost:4310"),
  rateLimit: Number(envOr("PAYONPASS_RATE_LIMIT", "300")),
});
const port = Number(envOr("PAYONPASS_API_PORT", "4311"));
await app.listen({ port, host: envOr("PAYONPASS_API_HOST", "127.0.0.1") });
await workbench.start();
log.info({ port, chainId: deployment.chainId }, "listening");

const cleanUp = async () => {
  await sql`delete from sessions where expires_at < now()`;
  await sql`delete from idempotency_keys where created_at < now() - interval '1 day'`;
};
await repeat(log, 60 * 60 * 1000, cleanUp, signal);
await app.close();
await workbench.stop();
await sql.end({ timeout: 5 });
