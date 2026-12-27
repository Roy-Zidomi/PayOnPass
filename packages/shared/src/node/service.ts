import { setTimeout as sleep } from "node:timers/promises";

import { type Logger, pino } from "pino";

export type { Logger } from "pino";

export function createLogger(service: string): Logger {
  return pino({
    name: service,
    level: process.env.LOG_LEVEL ?? "info",
    base: undefined,
    mixin: () => ({ service }),
  });
}

/** Aborted when the process is asked to stop. */
export function shutdownSignal(): AbortSignal {
  const controller = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => controller.abort());
  }
  return controller.signal;
}

/**
 * Repeats a task until the signal is aborted. A turn that fails is logged and tried again, more slowly each
 * time, because the usual cause is an RPC or a database that is away for a while.
 */
export async function repeat(
  log: Logger,
  intervalMs: number,
  task: () => Promise<void>,
  signal: AbortSignal,
): Promise<void> {
  let failures = 0;
  while (!signal.aborted) {
    try {
      await task();
      failures = 0;
    } catch (error) {
      failures += 1;
      log.error({ err: error, failures }, "turn failed, will try again");
    }
    const wait = failures === 0 ? intervalMs : Math.min(30_000, intervalMs * 2 ** failures);
    await sleep(wait, undefined, { signal }).catch(() => {});
  }
}
