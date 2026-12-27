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
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { Keeper } from "./keeper.ts";

const log = createLogger("keeper");
const deployment = readDeployment(env("PAYONPASS_DEPLOYMENT"));
const rpcUrl = env("PAYONPASS_RPC_URL");
const client = await connectChain(rpcUrl, deployment);
const sql = connectDatabase(env("DATABASE_URL"), { max: 3 });
await migrate(sql);

const account = privateKeyToAccount(env("PAYONPASS_KEEPER_KEY") as Hex);
// Nothing this process starts later needs the key.
delete process.env.PAYONPASS_KEEPER_KEY;
const keeper = new Keeper({ sql, client, rpcUrl, deployment, account, log });
log.info({ chainId: deployment.chainId, account: account.address }, "looking after jobs");

const interval = Number(envOr("PAYONPASS_POLL_MS", "1000"));
await repeat(
  log,
  interval,
  async () => {
    const active = await keeper.asOnlyKeeper(() => keeper.turn());
    if (!active) log.debug("another keeper is active");
  },
  shutdownSignal(),
);
await sql.end();
