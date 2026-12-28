import type { HistoryEntry, JobDetail } from "@payonpass/shared";

const CLIENT = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
export const AGENT = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc";
export const PANEL = [
  "0x1111111111111111111111111111111111111111",
  "0x2222222222222222222222222222222222222222",
  "0x3333333333333333333333333333333333333333",
] as const;

/** An open job without an offer. Tests change what they are about. */
export function job(changes: Partial<JobDetail> = {}): JobDetail {
  return {
    jobId: "7",
    specHash: `0x${"ab".repeat(32)}`,
    title: "Round a cart discount once",
    client: CLIENT,
    provider: null,
    price: null,
    budget: "0",
    prepaid: "0",
    workSeconds: null,
    status: "open",
    funded: false,
    court: "none",
    deliverable: null,
    commitDeadline: null,
    revealDeadline: null,
    verdict: null,
    resultHash: null,
    createdAt: 1_000,
    submitDeadline: 10_000,
    expiredAt: 20_000,
    finality: "finalized",
    spec: null,
    preflight: "passed",
    offers: [],
    votes: [],
    run: null,
    history: [],
    ...changes,
  };
}

/** Events of a job, in order. Each one is a transaction of its own unless `tx` says otherwise. */
export function history(
  ...entries: (Pick<HistoryEntry, "name"> &
    Partial<Pick<HistoryEntry, "payload" | "finality">> & { tx?: number })[]
): HistoryEntry[] {
  return entries.map(({ name, payload = {}, finality = "finalized", tx }, index) => ({
    name,
    payload,
    finality,
    txHash: `0x${String(tx ?? index).padStart(64, "0")}`,
    time: 1_000 + (tx ?? index) * 60,
  }));
}
