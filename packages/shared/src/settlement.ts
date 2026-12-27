import type { VoteVerdict } from "./evidence.ts";

const BPS = 10_000n;

export type Outcome = VoteVerdict | "inconclusive" | "noSubmission";

export interface SettlementTerms {
  budget: bigint;
  platformFeeBps: bigint;
  feePerVote: bigint;
  panelSize: number;
  quorum: number;
}

/** `null` is a vote that was never opened. */
export type OpenedVote = { verdict: VoteVerdict; resultHash: string } | null;

export interface Settlement {
  outcome: Outcome;
  /** Net change of each side, in token base units. The four always add up to zero. */
  delta: { client: bigint; agent: bigint; platform: bigint; verifiers: bigint };
  /** Panel positions whose vote matched the outcome and is paid. */
  paidVotes: number[];
}

/**
 * MVP settlement rules of PRD 8.4, without agent bonds. Mirrors `VerificationCourt.finalize`; both are tested
 * against vectors/settlement.json. Used to explain an outcome, never to move money.
 *
 * @param votes one entry per panel seat, or `null` when the agent never submitted
 */
export function settle(terms: SettlementTerms, votes: readonly OpenedVote[] | null): Settlement {
  if (votes === null) return refundInFull("noSubmission");
  if (votes.length !== terms.panelSize)
    throw new RangeError("one entry per panel seat is required");

  const winner = votes.find(
    (vote) =>
      vote !== null && votes.filter((other) => sameVote(vote, other)).length >= terms.quorum,
  );
  if (!winner) return refundInFull("inconclusive");

  const paidVotes = votes.flatMap((vote, seat) => (sameVote(winner, vote) ? [seat] : []));
  const verifiers = terms.feePerVote * BigInt(paidVotes.length);
  if (winner.verdict !== "pass") {
    return {
      outcome: winner.verdict,
      delta: { client: -verifiers, agent: 0n, platform: 0n, verifiers },
      paidVotes,
    };
  }
  const platform = (terms.budget * terms.platformFeeBps) / BPS;
  return {
    outcome: "pass",
    delta: {
      client: -(terms.budget + verifiers),
      agent: terms.budget - platform,
      platform,
      verifiers,
    },
    paidVotes,
  };
}

function sameVote(a: OpenedVote, b: OpenedVote): boolean {
  return a !== null && b !== null && a.verdict === b.verdict && a.resultHash === b.resultHash;
}

function refundInFull(outcome: Outcome): Settlement {
  return { outcome, delta: { client: 0n, agent: 0n, platform: 0n, verifiers: 0n }, paidVotes: [] };
}
