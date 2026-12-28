import type { Address, HistoryEntry, JobDetail } from "@payonpass/shared";

import type { Punch } from "./job";

/** Where the money of a job came from and went to, added up from the events on the chain. */
export interface Ledger {
  budget: bigint;
  prepaid: bigint;
  toAgent: bigint;
  toPlatform: bigint;
  toVerifiers: bigint;
  /** The budget and any part of the verification fee that was not used. */
  toClient: bigint;
}

export function ledgerOf(history: readonly HistoryEntry[]): Ledger {
  const total = (...names: string[]) =>
    history
      .filter(({ name }) => names.includes(name))
      .reduce((sum, { payload }) => sum + BigInt(payload.amount ?? 0), 0n);
  return {
    budget: total("JobFunded"),
    prepaid: total("VerificationPrepaid"),
    toAgent: total("PaymentReleased"),
    toPlatform: total("PlatformFeeAccrued"),
    toVerifiers: total("VerifierPaid"),
    toClient: total("Refunded", "VerificationFeeReturned"),
  };
}

/** One mark per seat on the panel, in a fixed order. */
export function punchesOf(
  job: Pick<JobDetail, "votes" | "court">,
  panel: readonly Address[],
): Punch[] {
  return panel.map((verifier) => {
    const vote = job.votes.find((candidate) => candidate.verifier === verifier);
    if (!vote) return "waiting";
    if (!vote.verdict) return job.court === "finalized" ? "void" : "sealed";
    return vote.verdict === "invalid" ? "void" : vote.verdict;
  });
}
