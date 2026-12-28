import { isTerminal, type JobDetail, type JobSummary, type StopReason } from "@payonpass/shared";

/** Faces of a punch mark. It stays blank until the vote behind it is open. */
export type Punch = "waiting" | "sealed" | "pass" | "fail" | "void";

export interface JobState {
  label: string;
  punch: Punch;
  money: "none" | "locked" | "paid" | "returned";
}

type Known = Pick<JobSummary, "status" | "court" | "verdict" | "provider" | "funded">;

/** What a job is doing, in the words of the app (PRD 6.1 and 6.2). */
export function describeJob(job: Known): JobState {
  switch (job.status) {
    case "open":
      return {
        label: job.provider ? "Offer accepted, not paid yet" : "Open for offers",
        punch: "waiting",
        money: "none",
      };
    case "funded":
      return { label: "Agent is working", punch: "waiting", money: "locked" };
    case "submitted":
      return {
        label: job.court === "reveal" ? "Votes are being opened" : "Verifiers run the tests",
        punch: "sealed",
        money: "locked",
      };
    case "completed":
      return { label: "Passed, agent paid", punch: "pass", money: "paid" };
    case "expired":
      return { label: "Deadline passed, refunded", punch: "void", money: "returned" };
    case "rejected":
      return rejected(job);
  }
}

function rejected({ verdict, funded }: Known): JobState {
  if (!funded) return { label: "Cancelled", punch: "void", money: "none" };
  const refunded = { money: "returned" } as const;
  switch (verdict) {
    case "fail":
      return { label: "Failed, refunded", punch: "fail", ...refunded };
    case "invalid":
      return { label: "Tests could not run, refunded", punch: "void", ...refunded };
    case "inconclusive":
      return { label: "Verifiers disagreed, refunded", punch: "void", ...refunded };
    // Only a job without a round of voting can be rejected without a verdict.
    case "pass":
    case "none":
    case null:
      return { label: "No patch in time, refunded", punch: "void", ...refunded };
  }
}

export interface Stage {
  label: string;
  /** `null` while it has not happened. */
  time: number | null;
}

/** The way of a job, with the stages that it skipped left out. */
export function stagesOf(job: JobDetail): Stage[] {
  const timeOf = (...names: string[]) =>
    job.history.find((entry) => names.includes(entry.name))?.time ?? null;
  const posted = { label: "Posted", time: timeOf("JobCreated") };
  const paid = { label: "Paid in", time: timeOf("JobFunded") };
  const handedIn = { label: "Handed in", time: timeOf("JobSubmitted") };
  const checked = { label: "Checked", time: timeOf("VerdictFinalized") };
  const ended = timeOf("JobCompleted", "JobRejected", "JobExpired");
  if (!isTerminal(job.status)) {
    return [posted, paid, handedIn, checked, { label: "Settled", time: null }];
  }
  if (!job.funded) return [posted, { label: "Cancelled", time: ended }];
  const end = { label: job.status === "completed" ? "Agent paid" : "Refunded", time: ended };
  return [posted, paid, handedIn, checked, end].filter(({ time }) => time !== null);
}

export const STOP_REASON_TEXT: Record<StopReason, string> = {
  solved: "It believes the tests pass",
  gave_up: "It gave up",
  budget_reached: "It reached its spending limit",
  time_reached: "It ran out of time",
  steps_reached: "It reached its limit of steps",
  provider_error: "The language model did not answer",
  internal_error: "Something broke on the side of the agent",
};
