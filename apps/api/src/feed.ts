import { type Database, JOB_CHANNEL } from "@payonpass/shared/db";

type Listener = () => void;

/** Tells open job pages that something changed. One database connection serves all of them. */
export class JobFeed {
  readonly #sql: Database;
  readonly #listeners = new Map<string, Set<Listener>>();

  constructor(sql: Database) {
    this.#sql = sql;
  }

  async start(): Promise<void> {
    await this.#sql.listen(
      JOB_CHANNEL,
      (jobId) => this.#listeners.get(jobId)?.forEach((listener) => listener()),
      // Also runs after a lost connection. Changes in between were missed, so everyone reads again.
      () => this.#listeners.forEach((listeners) => listeners.forEach((listener) => listener())),
    );
  }

  /** Returns the function that ends the subscription. */
  subscribe(jobId: bigint, listener: Listener): () => void {
    const key = jobId.toString();
    const listeners = this.#listeners.get(key) ?? new Set();
    this.#listeners.set(key, listeners.add(listener));
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.#listeners.delete(key);
    };
  }

  async announce(jobId: bigint): Promise<void> {
    await this.#sql.notify(JOB_CHANNEL, jobId.toString());
  }
}
