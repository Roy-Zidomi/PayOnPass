import type { JobStatus } from "@payonpass/shared";

/** What the contracts say about a job. Read from the chain itself, never from our servers. */
export interface ChainJob {
  client: `0x${string}`;
  status: JobStatus;
  budget: bigint;
  prepaid: bigint;
  submitDeadline: number;
  expiredAt: number;
  /** A round of voting was opened, so the prepaid fee belongs to `finalize`. */
  hasRound: boolean;
  canFinalize: boolean;
}

export type Rescue = "finalize" | "rejectNoSubmission" | "claimRefund" | "reclaimPrepaid";

/**
 * The transaction that moves a stuck job forward, if there is one. The keeper normally sends it. Any wallet may
 * do it as well, so money never waits for our servers (INV-5, DNA-4).
 */
export function rescueFor(job: ChainJob, now: number): Rescue | null {
  switch (job.status) {
    case "funded":
      if (now >= job.expiredAt) return "claimRefund";
      return now > job.submitDeadline ? "rejectNoSubmission" : null;
    case "submitted":
      if (job.canFinalize) return "finalize";
      return now >= job.expiredAt ? "claimRefund" : null;
    case "rejected":
    case "expired":
      return job.prepaid > 0n && !job.hasRound ? "reclaimPrepaid" : null;
    case "open":
    case "completed":
      return null;
  }
}
