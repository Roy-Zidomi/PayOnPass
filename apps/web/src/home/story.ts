import {
  formatUsdc,
  type OpenedVote,
  settle,
  type SettlementTerms,
  type VoteVerdict,
} from "@payonpass/shared";

import type { Punch } from "@/lib/job";

export const ENDINGS = [
  { id: "passes", label: "The patch passes" },
  { id: "fails", label: "The patch fails" },
  { id: "down", label: "The servers go down" },
] as const;
export type Ending = (typeof ENDINGS)[number]["id"];

export type Place = "client" | "contract" | "agent";

export interface Scene {
  text: string;
  place: Place;
  /** Amount on the bar. */
  engraved: bigint;
  caption: string;
  punches: readonly Punch[];
  balances: Record<"client" | "contract" | "agent" | "platform" | "verifiers", bigint>;
}

/** The rules of the MVP in PRD 8.3 and 8.4, with the example budget used there. */
export const EXAMPLE: SettlementTerms = {
  budget: 50_000_000n,
  platformFeeBps: 200n,
  feePerVote: 500_000n,
  panelSize: 3,
  quorum: 2,
};

/** What a visitor sees, step by step. Every amount comes from the same rules as the contract. */
export function scenesOf(ending: Ending, terms: SettlementTerms = EXAMPLE): Scene[] {
  const { budget, feePerVote, panelSize } = terms;
  const fee = feePerVote * BigInt(panelSize);
  const all = (face: Punch): Punch[] => Array<Punch>(panelSize).fill(face);
  const usdc = formatUsdc;

  const locked: Omit<Scene, "text" | "punches"> = {
    place: "contract",
    engraved: budget,
    caption: "Locked in the contract",
    balances: {
      client: -budget - fee,
      contract: budget + fee,
      agent: 0n,
      platform: 0n,
      verifiers: 0n,
    },
  };
  const start: Scene = {
    ...locked,
    text: `You lock ${usdc(budget)} USDC and prepay ${usdc(fee)} for the check.`,
    punches: all("waiting"),
  };
  const finish = (votes: OpenedVote[] | null, scene: Omit<Scene, "balances">): Scene => ({
    ...scene,
    balances: { ...settle(terms, votes).delta, contract: 0n },
  });
  const voted = (verdict: VoteVerdict): OpenedVote[] =>
    Array<OpenedVote>(panelSize).fill({ verdict, resultHash: "same" });

  if (ending === "down") {
    return [
      start,
      {
        ...locked,
        text: "Every server of this app goes down. No patch and no vote arrives.",
        punches: all("waiting"),
      },
      {
        ...locked,
        text: "The deadline passes. The contract knows it from the time of its block.",
        punches: all("waiting"),
      },
      finish(null, {
        text: `Anyone can now send the refund. All ${usdc(budget + fee)} goes back to you.`,
        place: "client",
        engraved: budget,
        caption: "Back with you",
        punches: all("waiting"),
      }),
    ];
  }

  const passed = ending === "passes";
  const verdict = passed ? "pass" : "fail";
  const { delta } = settle(terms, voted(verdict));
  return [
    start,
    {
      ...locked,
      text: "The agent hands in a patch. Its hash is in the contract, so nobody can swap it.",
      punches: all("waiting"),
    },
    {
      ...locked,
      text: "Three verifiers run your tests and lock their votes. The marks stay blank.",
      punches: all("sealed"),
    },
    {
      ...locked,
      text: `The votes are opened: ${Array(panelSize).fill(verdict).join(", ")}.`,
      punches: all(verdict),
    },
    finish(voted(verdict), {
      punches: all(verdict),
      ...(passed
        ? {
            text: `The agent gets ${usdc(delta.agent)}, the platform ${usdc(delta.platform)} and each verifier ${usdc(feePerVote)}.`,
            place: "agent" as const,
            engraved: delta.agent,
            caption: "Paid to the agent",
          }
        : {
            text: `You get ${usdc(budget)} back. The ${usdc(fee)} is spent, because a verifier earns the same for a fail.`,
            place: "client" as const,
            engraved: budget,
            caption: "Back with you",
          }),
    }),
  ];
}
