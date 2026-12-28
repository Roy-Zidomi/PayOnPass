import { COURT_VERDICTS } from "@payonpass/shared";
import { describe, expect, it } from "vitest";

import { historySteps } from "@/lib/history";
import { describeJob, stagesOf } from "@/lib/job";
import { ledgerOf, punchesOf } from "@/lib/money";

import { AGENT, history, job, PANEL } from "./fixtures";

const code = (verdict: (typeof COURT_VERDICTS)[number]) => COURT_VERDICTS.indexOf(verdict);

describe("the state of a job (OPS-1)", () => {
  it.each([
    [{ status: "open" }, "Open for offers", "none"],
    [{ status: "open", provider: AGENT }, "Offer accepted, not paid yet", "none"],
    [{ status: "funded", funded: true }, "Agent is working", "locked"],
    [{ status: "submitted", funded: true, court: "commit" }, "Verifiers run the tests", "locked"],
    [{ status: "submitted", funded: true, court: "reveal" }, "Votes are being opened", "locked"],
    [{ status: "completed", funded: true, verdict: "pass" }, "Passed, agent paid", "paid"],
    [{ status: "rejected", funded: true, verdict: "fail" }, "Failed, refunded", "returned"],
    [
      { status: "rejected", funded: true, verdict: "invalid" },
      "Tests could not run, refunded",
      "returned",
    ],
    [
      { status: "rejected", funded: true, verdict: "inconclusive" },
      "Verifiers disagreed, refunded",
      "returned",
    ],
    [{ status: "rejected", funded: true }, "No patch in time, refunded", "returned"],
    [{ status: "rejected", funded: false }, "Cancelled", "none"],
    [{ status: "expired", funded: true }, "Deadline passed, refunded", "returned"],
  ] as const)("%o is %s", (changes, label, money) => {
    expect(describeJob(job(changes))).toMatchObject({ label, money });
  });

  it("shows every stage while a job runs", () => {
    const stages = stagesOf(
      job({
        status: "funded",
        funded: true,
        history: history({ name: "JobCreated" }, { name: "JobFunded" }),
      }),
    );
    expect(stages.map(({ label, time }) => [label, time])).toEqual([
      ["Posted", 1_000],
      ["Paid in", 1_060],
      ["Handed in", null],
      ["Checked", null],
      ["Settled", null],
    ]);
  });

  it("leaves out the stages that a finished job has skipped", () => {
    const events = history({ name: "JobCreated" }, { name: "JobFunded" }, { name: "JobExpired" });
    const refunded = job({ status: "expired", funded: true, history: events });
    expect(stagesOf(refunded).map(({ label }) => label)).toEqual(["Posted", "Paid in", "Refunded"]);

    const cancelled = history({ name: "JobCreated" }, { name: "JobRejected" });
    expect(
      stagesOf(job({ status: "rejected", history: cancelled })).map(({ label }) => label),
    ).toEqual(["Posted", "Cancelled"]);
  });
});

describe("the money of a job", () => {
  it("adds up what the events say", () => {
    const ledger = ledgerOf(
      history(
        { name: "VerificationPrepaid", payload: { amount: "1500000" } },
        { name: "JobFunded", payload: { amount: "50000000" } },
        { name: "VerifierPaid", payload: { amount: "500000", verifier: PANEL[0] }, tx: 9 },
        { name: "VerifierPaid", payload: { amount: "500000", verifier: PANEL[1] }, tx: 9 },
        { name: "VerificationFeeReturned", payload: { amount: "500000" }, tx: 9 },
        { name: "Refunded", payload: { amount: "50000000" }, tx: 9 },
      ),
    );
    expect(ledger).toEqual({
      budget: 50_000_000n,
      prepaid: 1_500_000n,
      toAgent: 0n,
      toPlatform: 0n,
      toVerifiers: 1_000_000n,
      toClient: 50_500_000n,
    });
    expect(ledger.budget + ledger.prepaid).toBe(
      ledger.toAgent + ledger.toPlatform + ledger.toVerifiers + ledger.toClient,
    );
  });

  it("has one mark per seat, in the order of the panel", () => {
    const vote = (seat: 0 | 1 | 2, verdict: "pass" | "fail" | "invalid" | null) => ({
      verifier: PANEL[seat],
      commitment: `0x${"0".repeat(64)}` as const,
      verdict,
      resultHash: null,
      paid: "0",
    });
    const votes = [vote(2, "fail"), vote(0, null)];
    expect(punchesOf({ court: "commit", votes }, PANEL)).toEqual(["sealed", "waiting", "fail"]);
    // A vote that was never opened says nothing once the round is over.
    expect(punchesOf({ court: "finalized", votes }, PANEL)).toEqual(["void", "waiting", "fail"]);
    expect(punchesOf({ court: "reveal", votes: [vote(1, "invalid")] }, PANEL)[1]).toBe("void");
  });
});

describe("the history of a job", () => {
  it("has one entry per transaction, in words", () => {
    const steps = historySteps(
      history(
        { name: "JobCreated" },
        { name: "OfferAccepted", payload: { price: "50000000", workSeconds: 3600 }, tx: 1 },
        { name: "ProviderSet", tx: 1 },
        { name: "JobFunded", payload: { amount: "50000000" }, tx: 2 },
        { name: "VoteRevealed", payload: { verifier: PANEL[0], verdict: code("fail") }, tx: 3 },
        { name: "VerdictFinalized", payload: { verdict: code("fail") }, tx: 4 },
        { name: "JobRejected", tx: 4 },
        { name: "Refunded", payload: { amount: "50000000" }, tx: 4, finality: "safe" },
      ),
    );
    expect(steps.map(({ lines }) => lines)).toEqual([
      ["Job posted"],
      ["Offer accepted: 50.00 USDC for up to 1 h of work"],
      ["50.00 USDC locked in the contract"],
      ["Verifier 0x1111\u20261111 voted fail"],
      ["Verdict: fail", "Job closed", "50.00 USDC returned to the client"],
    ]);
  });

  it("tells a cancelled job from a rejected one (TGS-5)", () => {
    const [, last] = historySteps(history({ name: "JobCreated" }, { name: "JobRejected" }));
    expect(last?.lines).toEqual(["Job cancelled by the client"]);
  });
});
