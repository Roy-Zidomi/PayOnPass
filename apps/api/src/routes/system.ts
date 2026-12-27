import type { Health } from "@payonpass/shared";
import type { FastifyInstance } from "fastify";

import type { Context } from "../context.ts";
import { readMarket } from "../market.ts";

const PAUSE_CHECK_MS = 10_000;

export function systemRoutes(app: FastifyInstance, context: Context): void {
  const { sql, client, deployment, market, log } = context;
  let checkedAt = Date.now();

  app.get("/v1/config", async () => {
    // Everything except `paused` is fixed on-chain, so an RPC that is away does not take the app down.
    if (Date.now() - checkedAt > PAUSE_CHECK_MS) {
      checkedAt = Date.now();
      await readMarket(client, deployment).then(
        (current) => Object.assign(market, current),
        (error: unknown) => log.warn({ err: error }, "cannot read the market settings"),
      );
    }
    return market;
  });

  app.get("/v1/health", async (): Promise<Health> => {
    const [cursor] = await sql<
      { latest: bigint; safe: bigint; finalized: bigint; seconds: number }[]
    >`
      select latest, safe, finalized, extract(epoch from now() - updated_at)::int as seconds
      from chain_cursor where chain_id = ${deployment.chainId}`;
    if (!cursor) return { ok: false, chain: null };
    return {
      // PRD 12: an indexer that is more than a minute behind is an alarm.
      ok: cursor.seconds <= 60,
      chain: {
        latest: cursor.latest.toString(),
        safe: cursor.safe.toString(),
        finalized: cursor.finalized.toString(),
        secondsBehind: cursor.seconds,
      },
    };
  });
}
