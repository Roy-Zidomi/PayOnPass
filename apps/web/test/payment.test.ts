import { describe, expect, it } from "vitest";

import { isDone, PAYMENT_STEPS, type PaymentState } from "@/lib/payment";

import { AGENT } from "./fixtures";

const TERMS = { price: 50_000_000n, fee: 1_500_000n };
const NOTHING: PaymentState = {
  provider: null,
  budget: 0n,
  prepaid: 0n,
  funded: false,
  feeAllowance: 0n,
  priceAllowance: 0n,
};
const left = (state: PaymentState) => PAYMENT_STEPS.filter((step) => !isDone(step, state, TERMS));

describe("paying for a job in steps (DNA-3)", () => {
  it("starts with every step ahead", () => {
    expect(left(NOTHING)).toEqual(PAYMENT_STEPS);
  });

  it("goes on after the last step that is on the chain", () => {
    const accepted = { ...NOTHING, provider: AGENT, budget: TERMS.price } as const;
    expect(left(accepted)).toEqual(["allowFee", "allowPrice", "prepay", "fund"]);
    // Taking the fee used up the allowance, and must not be asked for again.
    expect(left({ ...accepted, prepaid: TERMS.fee })).toEqual(["allowPrice", "fund"]);
  });

  it("never repeats a payment", () => {
    const paid: PaymentState = {
      provider: AGENT,
      budget: TERMS.price,
      prepaid: TERMS.fee,
      funded: true,
      feeAllowance: 0n,
      priceAllowance: 0n,
    };
    expect(left(paid)).toEqual([]);
  });

  it("sets the budget again when it is not the price of the offer (PNW-3)", () => {
    const state = { ...NOTHING, provider: AGENT, budget: TERMS.price + 1n } as const;
    expect(left(state)).toContain("setBudget");
  });

  it("accepts a larger allowance, and asks when it is too small", () => {
    expect(isDone("allowPrice", { ...NOTHING, priceAllowance: TERMS.price }, TERMS)).toBe(true);
    expect(isDone("allowPrice", { ...NOTHING, priceAllowance: TERMS.price - 1n }, TERMS)).toBe(
      false,
    );
  });
});
