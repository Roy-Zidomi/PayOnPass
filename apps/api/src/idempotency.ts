import { createHash } from "node:crypto";

import { canonicalJson } from "@payonpass/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { walletOf } from "./auth.ts";
import type { Context } from "./context.ts";
import { HttpError } from "./errors.ts";

declare module "fastify" {
  interface FastifyRequest {
    idempotency?: { scope: string; key: string } | undefined;
  }
}

/**
 * Every POST accepts an `Idempotency-Key` header (PRD 9.5). A repeated request gets the first answer again and
 * does nothing. Signing in is left out: its nonce already works only once, and its answer is a secret.
 */
export function registerIdempotency(app: FastifyInstance, context: Context): void {
  const { sql } = context;

  app.addHook("preHandler", async (request, reply) => {
    const key = request.headers["idempotency-key"];
    if (request.method !== "POST" || key === undefined || isAuth(request)) return;
    if (typeof key !== "string" || !/^[\w-]{8,100}$/.test(key)) {
      throw new HttpError(
        400,
        "invalid_request",
        "Idempotency-Key must be 8 to 100 letters or digits",
      );
    }
    const sender = (await walletOf(context, request)) ?? request.ip;
    const scope = `${request.method} ${request.url} ${sender}`;
    const requestHash = createHash("sha256")
      .update(canonicalJson(request.body ?? null))
      .digest("hex");
    const created = await sql`
      insert into idempotency_keys (scope, key, request_hash) values (${scope}, ${key}, ${requestHash})
      on conflict (scope, key) do update
        set request_hash = excluded.request_hash, created_at = now()
        -- The server stopped before it could answer. Then the request may run again.
        where idempotency_keys.status is null
          and idempotency_keys.created_at < now() - interval '5 minutes'
      returning key`;
    if (created.length > 0) {
      request.idempotency = { scope, key };
      return;
    }
    const [first] = await sql<{ request_hash: string; status: number | null; response: unknown }[]>`
      select request_hash, status, response from idempotency_keys
      where scope = ${scope} and key = ${key}`;
    if (first && first.request_hash !== requestHash) {
      throw new HttpError(422, "idempotency_key_reused", "This key was used for another request");
    }
    if (!first || first.status === null) {
      throw new HttpError(409, "request_in_progress", "The same request is still being handled");
    }
    return reply
      .code(first.status)
      .header("idempotency-replayed", "true")
      .type("application/json; charset=utf-8")
      .send(JSON.stringify(first.response));
  });

  app.addHook("onSend", async (request, reply, payload) => {
    if (!request.idempotency) return payload;
    const { scope, key } = request.idempotency;
    request.idempotency = undefined;
    // After an error of ours or a rate limit the caller should be able to try again.
    if (reply.statusCode >= 500 || reply.statusCode === 429 || typeof payload !== "string") {
      await sql`delete from idempotency_keys where scope = ${scope} and key = ${key}`;
    } else {
      await sql`
        update idempotency_keys
        set status = ${reply.statusCode}, response = ${sql.json(JSON.parse(payload) as never)}
        where scope = ${scope} and key = ${key}`;
    }
    return payload;
  });
}

const isAuth = (request: FastifyRequest) => request.url.startsWith("/v1/auth/");
