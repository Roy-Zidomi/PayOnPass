import { describe, expect, it } from "vitest";

import type { StoredEvent } from "../src/decode.ts";
import { projectJob } from "../src/project.ts";

const market = { court: `0x${"c0".repeat(20)}`, marketHook: `0x${"40".repeat(20)}` };
const specHash = `0x${"5e".repeat(32)}`;
const verifier = `0x${"4e".repeat(20)}`;

let block = 0n;
function event(name: string, payload: StoredEvent["payload"] = {}): StoredEvent {
  block += 1n;
  return {
    blockHash: `0x${block}`,
    blockNumber: block,
    blockTime: 1_000n + block,
    txHash: "0x",
    logIndex: 0,
    name,
    jobId: 1n,
    payload,
  };
}

const opening = (change: { evaluator?: string; hook?: string; description?: string } = {}) => [
  event("JobCreated", {
    client: "0xc1",
    provider: "0x0",
    evaluator: change.evaluator ?? market.court,
    expiredAt: "9000",
  }),
  event("JobDescribed", {
    hook: change.hook ?? market.marketHook,
    description: change.description ?? specHash,
  }),
];

describe("projectJob", () => {
  it.each([
    ["another evaluator", { evaluator: `0x${"ee".repeat(20)}` }],
    ["another hook", { hook: `0x${"ee".repeat(20)}` }],
    ["free text instead of a specification hash", { description: "fix my bug please" }],
  ])("TGS4 leaves out a job with %s", (_, change) => {
    expect(projectJob(opening(change), market)).toBeNull();
  });

  it("starts as an open job without money", () => {
    expect(projectJob(opening(), market)).toMatchObject({
      specHash,
      acpState: "open",
      courtState: "none",
      budget: "0",
      prepaid: "0",
      provider: null,
      expiredAt: "9000",
    });
  });

  it("follows a job through the vote", () => {
    const job = projectJob(
      [
        ...opening(),
        event("ProviderSet", { provider: "0xa1" }),
        event("OfferAccepted", { provider: "0xa1", price: "50", workSeconds: "3600" }),
        event("BudgetSet", { amount: "50" }),
        event("VerificationPrepaid", { client: "0xc1", amount: "5" }),
        event("JobFunded", { client: "0xc1", amount: "50" }),
        event("JobSubmitted", { provider: "0xa1", deliverable: "0xd1" }),
        event("RoundOpened", {
          round: "1",
          deliverable: "0xd1",
          commitDeadline: "2000",
          revealDeadline: "3000",
        }),
        event("VoteCommitted", { round: "1", verifier, commitment: "0xaa" }),
        event("RevealStarted", { round: "1", revealDeadline: "2500" }),
        event("VoteRevealed", { round: "1", verifier, verdict: 1, resultHash: "0xbb" }),
        event("VerdictFinalized", { round: "1", verdict: 1, resultHash: "0xbb", agreeing: "1" }),
        event("VerifierPaid", { verifier, amount: "5" }),
        event("JobCompleted", { evaluator: market.court, reason: "0xbb" }),
      ],
      market,
    );
    expect(job).toMatchObject({
      acpState: "completed",
      courtState: "finalized",
      provider: "0xa1",
      budget: "50",
      prepaid: "0",
      revealDeadline: "2500",
      verdict: "pass",
      resultHash: "0xbb",
      votes: [{ round: 1, verifier, commitment: "0xaa", verdict: "pass", paid: "5" }],
    });
  });

  it("INV3 refuses events that move a job out of a final state", () => {
    const events = [...opening(), event("JobExpired"), event("JobCompleted")];
    expect(() => projectJob(events, market)).toThrow("final state expired");
  });
});
