/** Numbers of `IAgenticCommerce.JobStatus`, in contract order. */
export const JOB_STATUSES = [
  "open",
  "funded",
  "submitted",
  "completed",
  "rejected",
  "expired",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Numbers of `IVerificationCourt.Verdict`, in contract order. */
export const COURT_VERDICTS = ["none", "pass", "fail", "invalid", "inconclusive"] as const;
export type CourtVerdict = (typeof COURT_VERDICTS)[number];

/** How sure it is that a block stays. `latest` can still disappear in a reorg. */
export const FINALITIES = ["latest", "safe", "finalized"] as const;
export type Finality = (typeof FINALITIES)[number];

export function isTerminal(status: JobStatus): boolean {
  return status === "completed" || status === "rejected" || status === "expired";
}

export function jobStatusFrom(value: number): JobStatus {
  return at(JOB_STATUSES, value);
}

export function courtVerdictFrom(value: number): CourtVerdict {
  return at(COURT_VERDICTS, value);
}

function at<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) throw new RangeError(`unknown value ${index}`);
  return item;
}
