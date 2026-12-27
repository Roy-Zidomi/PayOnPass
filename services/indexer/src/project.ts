import {
  type CourtVerdict,
  courtVerdictFrom,
  Hex32,
  isTerminal,
  type JobStatus,
  type VoteVerdict,
} from "@payonpass/shared";

import type { ChainEvent, StoredEvent } from "./decode.ts";

export type CourtState = "none" | "commit" | "reveal" | "finalized";

export interface JobProjection {
  specHash: string;
  client: string;
  provider: string | null;
  price: string | null;
  workSeconds: string | null;
  budget: string;
  prepaid: string;
  acpState: JobStatus;
  courtState: CourtState;
  deliverable: string | null;
  commitDeadline: string | null;
  revealDeadline: string | null;
  verdict: CourtVerdict | null;
  resultHash: string | null;
  createdTime: bigint;
  expiredAt: string;
  updatedBlock: bigint;
  votes: VoteProjection[];
}

export interface VoteProjection {
  round: number;
  verifier: string;
  commitment: string;
  verdict: VoteVerdict | null;
  resultHash: string | null;
  paid: string;
}

/**
 * Builds the state of one job from all of its events, oldest first. The same events always give the same
 * result, which is what makes a reorg or a rebuild harmless.
 *
 * Returns `null` for a job that is not ours: another evaluator, another hook, or a description that is not a
 * specification hash (TGS-4).
 */
export function projectJob(
  events: readonly StoredEvent[],
  market: { court: string; marketHook: string },
): JobProjection | null {
  const [created, described] = events;
  if (created?.name !== "JobCreated" || described?.name !== "JobDescribed") return null;
  if (created.payload.evaluator !== market.court) return null;
  if (described.payload.hook !== market.marketHook) return null;
  const specHash = Hex32.safeParse(described.payload.description);
  if (!specHash.success) return null;

  const job: JobProjection = {
    specHash: specHash.data,
    client: text(created, "client"),
    provider: null,
    price: null,
    workSeconds: null,
    budget: "0",
    prepaid: "0",
    acpState: "open",
    courtState: "none",
    deliverable: null,
    commitDeadline: null,
    revealDeadline: null,
    verdict: null,
    resultHash: null,
    createdTime: created.blockTime,
    expiredAt: text(created, "expiredAt"),
    updatedBlock: created.blockNumber,
    votes: [],
  };
  for (const event of events) {
    apply(job, event);
    job.updatedBlock = event.blockNumber;
  }
  return job;
}

function apply(job: JobProjection, event: ChainEvent): void {
  switch (event.name) {
    case "ProviderSet":
      job.provider = text(event, "provider");
      break;
    case "OfferAccepted":
      job.price = text(event, "price");
      job.workSeconds = text(event, "workSeconds");
      break;
    case "BudgetSet":
      job.budget = text(event, "amount");
      break;
    case "VerificationPrepaid":
      job.prepaid = text(event, "amount");
      break;
    case "JobFunded":
      move(job, "funded");
      break;
    case "JobSubmitted":
      move(job, "submitted");
      job.deliverable = text(event, "deliverable");
      break;
    case "JobCompleted":
      move(job, "completed");
      break;
    case "JobRejected":
      move(job, "rejected");
      break;
    case "JobExpired":
      move(job, "expired");
      break;
    case "RoundOpened":
      job.courtState = "commit";
      job.commitDeadline = text(event, "commitDeadline");
      job.revealDeadline = text(event, "revealDeadline");
      break;
    case "RevealStarted":
      job.courtState = "reveal";
      job.revealDeadline = text(event, "revealDeadline");
      break;
    case "VoteCommitted":
      job.votes.push({
        round: Number(event.payload.round),
        verifier: text(event, "verifier"),
        commitment: text(event, "commitment"),
        verdict: null,
        resultHash: null,
        paid: "0",
      });
      break;
    case "VoteRevealed": {
      const vote = voteOf(job, event);
      vote.verdict = courtVerdictFrom(Number(event.payload.verdict)) as VoteVerdict;
      vote.resultHash = text(event, "resultHash");
      break;
    }
    case "VerifierPaid":
      voteOf(job, event).paid = text(event, "amount");
      break;
    case "VerdictFinalized":
      job.courtState = "finalized";
      job.verdict = courtVerdictFrom(Number(event.payload.verdict));
      job.resultHash = job.verdict === "inconclusive" ? null : text(event, "resultHash");
      job.prepaid = "0";
      break;
    // The two other ways in which the prepaid fee leaves the Court.
    case "NoSubmissionRejected":
    case "VerificationFeeReturned":
      job.prepaid = "0";
      break;
    default:
      // Events that only tell the story, such as PaymentReleased. The job page reads them directly.
      break;
  }
}

function move(job: JobProjection, next: JobStatus): void {
  // INV-3 is proven for the contract. If this ever happens, the events are incomplete.
  if (isTerminal(job.acpState)) throw new Error(`job left the final state ${job.acpState}`);
  job.acpState = next;
}

function voteOf(job: JobProjection, event: ChainEvent): VoteProjection {
  const verifier = text(event, "verifier");
  const vote = job.votes.find((candidate) => candidate.verifier === verifier);
  if (!vote) throw new Error(`${event.name} for ${verifier}, who never locked a vote`);
  return vote;
}

function text(event: ChainEvent, key: string): string {
  const value = event.payload[key];
  if (value === undefined) throw new Error(`${event.name} has no ${key}`);
  return String(value);
}
