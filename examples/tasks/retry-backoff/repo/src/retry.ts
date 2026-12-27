export interface RetryOptions {
  /** Total number of calls, the first one included. */
  attempts: number;
  /** Wait before the second call. Doubles after every failure. */
  baseDelayMs: number;
  maxDelayMs: number;
  sleep: (ms: number) => Promise<void>;
}

/** Calls `task` until it succeeds or the attempts run out, then rethrows the last error. */
export async function retry<T>(task: () => Promise<T>, options: RetryOptions): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= options.attempts; attempt++) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      await options.sleep(options.baseDelayMs * 2 ** attempt);
    }
  }
  throw lastError;
}
