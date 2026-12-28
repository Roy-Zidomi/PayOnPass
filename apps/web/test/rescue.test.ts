import { describe, expect, it } from "vitest";

import { type ChainJob, rescueFor } from "@/lib/rescue";

const JOB: ChainJob = {
  client: "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
  status: "funded",
  budget: 50_000_000n,
  prepaid: 1_500_000n,
  submitDeadline: 10_000,
  expiredAt: 20_000,
  hasRound: false,
  canFinalize: false,
};

describe("the way out without our servers (INV-5, DNA-4)", () => {
  it("leaves a job alone while the agent has time", () => {
    expect(rescueFor(JOB, 9_999)).toBeNull();
    expect(rescueFor(JOB, 10_000)).toBeNull();
  });

  it("closes a job without a patch after its deadline", () => {
    expect(rescueFor(JOB, 10_001)).toBe("rejectNoSubmission");
  });

  it("refunds a paid job at its last deadline, no matter how far it got", () => {
    expect(rescueFor(JOB, 20_000)).toBe("claimRefund");
    const submitted = { ...JOB, status: "submitted", hasRound: true } as const;
    expect(rescueFor(submitted, 19_999)).toBeNull();
    expect(rescueFor(submitted, 20_000)).toBe("claimRefund");
  });

  it("prefers a verdict that is ready over a refund", () => {
    const ready = { ...JOB, status: "submitted", hasRound: true, canFinalize: true } as const;
    expect(rescueFor(ready, 15_000)).toBe("finalize");
    expect(rescueFor(ready, 25_000)).toBe("finalize");
  });

  it("returns a prepaid fee that no round of voting has used", () => {
    for (const status of ["rejected", "expired"] as const) {
      expect(rescueFor({ ...JOB, status }, 30_000)).toBe("reclaimPrepaid");
      expect(rescueFor({ ...JOB, status, prepaid: 0n }, 30_000)).toBeNull();
      expect(rescueFor({ ...JOB, status, hasRound: true }, 30_000)).toBeNull();
    }
  });

  it("has nothing to do for open and paid jobs", () => {
    expect(rescueFor({ ...JOB, status: "open" }, 30_000)).toBeNull();
    expect(rescueFor({ ...JOB, status: "completed" }, 30_000)).toBeNull();
  });
});
