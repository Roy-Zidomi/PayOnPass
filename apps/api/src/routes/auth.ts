import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { createNonce, signIn, signOut, walletOf } from "../auth.ts";
import type { Context } from "../context.ts";
import { parse } from "../errors.ts";

const SignIn = z.strictObject({
  message: z.string().max(2000),
  signature: z.string().regex(/^0x[0-9a-fA-F]{2,2000}$/),
});

export function authRoutes(app: FastifyInstance, context: Context): void {
  const strict = { config: { rateLimit: { max: Math.ceil(context.rateLimit / 5) } } };

  app.post("/v1/auth/nonce", strict, async () => ({ nonce: await createNonce(context) }));

  app.post("/v1/auth/verify", strict, async (request, reply) => ({
    wallet: await signIn(context, reply, parse(SignIn, request.body)),
  }));

  app.get("/v1/auth/session", async (request) => ({ wallet: await walletOf(context, request) }));

  app.post("/v1/auth/logout", async (request, reply) => {
    await signOut(context, request, reply);
    return { wallet: null };
  });
}
