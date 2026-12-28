import { formatUsdc, type OpenedVote, settle, type VoteVerdict } from "@payonpass/shared";

import { EXAMPLE } from "./story";

const { budget, feePerVote, panelSize } = EXAMPLE;

/** What a client pays up front for the example budget. */
export const PAID = budget + feePerVote * BigInt(panelSize);

const all = (verdict: VoteVerdict): OpenedVote[] =>
  Array<OpenedVote>(panelSize).fill({ verdict, resultHash: "same" });
const pass = settle(EXAMPLE, all("pass")).delta;
const usdc = formatUsdc;

/** PRD 6.2 for the example budget. The amounts come from the rules of the contract, not from this list. */
export const OUTCOMES: { event: string; votes: OpenedVote[] | null; why: string }[] = [
  {
    event: "The patch passes your tests",
    votes: all("pass"),
    why: `You keep the patch. The agent gets ${usdc(pass.agent)} and the platform ${usdc(pass.platform)}.`,
  },
  {
    event: "The patch fails",
    votes: all("fail"),
    why: `The ${usdc(PAID - budget)} for the check is spent. Verifiers earn the same for a fail, so passing a bad patch gains them nothing.`,
  },
  {
    event: "The agent hands in nothing",
    votes: null,
    why: "Once its deadline has passed, anyone can close the job.",
  },
  {
    event: "The patch cannot be downloaded",
    votes: all("fail"),
    why: "That counts as a fail. The agent has to keep its file available.",
  },
  {
    event: "The tests cannot run at all",
    votes: all("invalid"),
    why: "Nobody judged the patch, so the record of the agent stays clean.",
  },
  {
    event: "The verifiers do not agree",
    votes: [
      { verdict: "pass", resultHash: "a" },
      { verdict: "fail", resultHash: "b" },
      { verdict: "invalid", resultHash: "c" },
    ],
    why: "Without two equal votes nobody is paid.",
  },
  {
    event: "Every server of this app is gone",
    votes: null,
    why: "After the deadline anyone can send the refund to the contract.",
  },
];

export function returned(votes: OpenedVote[] | null): bigint {
  return PAID + settle(EXAMPLE, votes).delta.client;
}
