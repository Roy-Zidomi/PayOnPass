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

import { Indexer, LOG_RANGE } from "./indexer.ts";

const log = createLogger("indexer");
const deployment = readDeployment(env("PAYONPASS_DEPLOYMENT"));
const client = await connectChain(env("PAYONPASS_RPC_URL"), deployment);
const sql = connectDatabase(env("DATABASE_URL"), { max: 2 });
await migrate(sql);

const logRange = BigInt(envOr("PAYONPASS_LOG_RANGE", String(LOG_RANGE)));
const indexer = new Indexer({ sql, client, deployment, log, logRange });
if (process.argv.includes("--rebuild")) {
  await indexer.reset();
  await indexer.sync();
  log.info("rebuilt every job from the chain");
} else {
  log.info({ chainId: deployment.chainId, commerce: deployment.commerce }, "following the chain");
  const interval = Number(envOr("PAYONPASS_POLL_MS", "1000"));
  await repeat(log, interval, () => indexer.sync(), shutdownSignal());
}
await sql.end();
