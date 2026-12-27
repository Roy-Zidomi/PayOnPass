import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import fastify, { type FastifyInstance } from "fastify";

import type { Context } from "./context.ts";
import { HttpError } from "./errors.ts";
import { registerIdempotency } from "./idempotency.ts";
import { agentRoutes } from "./routes/agents.ts";
import { authRoutes } from "./routes/auth.ts";
import { jobRoutes } from "./routes/jobs.ts";
import { systemRoutes } from "./routes/system.ts";
import { taskRoutes } from "./routes/tasks.ts";

const MAX_BODY_BYTES = 256 * 1024;

export async function buildApp(context: Context): Promise<FastifyInstance> {
  const app = fastify({ bodyLimit: MAX_BODY_BYTES, forceCloseConnections: true });

  app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, request, reply) => {
    if (error instanceof HttpError) {
      const { code, message, issues } = error;
      return reply.code(error.status).send({ error: { code, message, ...(issues && { issues }) } });
    }
    // Fastify's own refusals: a body that is not JSON, too large, or a rate limit.
    if (error.statusCode && error.statusCode < 500) {
      const code = error.statusCode === 429 ? "too_many_requests" : "invalid_request";
      return reply.code(error.statusCode).send({ error: { code, message: error.message } });
    }
    context.log.error({ err: error, method: request.method, url: request.url }, "request failed");
    return reply
      .code(500)
      .send({ error: { code: "internal_error", message: "Something went wrong on our side" } });
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: { code: "not_found", message: "There is nothing here" } }),
  );
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("x-content-type-options", "nosniff").header("cache-control", "no-store");
  });

  await app.register(cors, {
    origin: [context.webOrigin],
    credentials: true,
    methods: ["GET", "POST", "PUT"],
    allowedHeaders: ["content-type", "idempotency-key"],
    exposedHeaders: ["idempotency-replayed"],
  });
  await app.register(rateLimit, { max: context.rateLimit, timeWindow: "1 minute" });
  registerIdempotency(app, context);

  systemRoutes(app, context);
  authRoutes(app, context);
  taskRoutes(app, context);
  jobRoutes(app, context);
  agentRoutes(app, context);
  return app;
}
