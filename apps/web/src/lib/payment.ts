import type { Address } from "@payonpass/shared";

/** What has to be on the chain before the agent starts. Read again before every step. */
export interface PaymentState {
  provider: Address | null;
  budget: bigint;
  prepaid: bigint;
  funded: boolean;
  /** What the client allows the Court and the escrow contract to take. */
  feeAllowance: bigint;
  priceAllowance: bigint;
}

export const PAYMENT_STEPS = [
  "accept",
  "setBudget",
  "allowFee",
  "allowPrice",
  "prepay",
  "fund",
] as const;
export type PaymentStep = (typeof PAYMENT_STEPS)[number];

/**
 * Which steps are behind us. The answer comes from the chain, so a closed tab or a lost connection never leads
 * to a second payment.
 */
export function isDone(
  step: PaymentStep,
  state: PaymentState,
  terms: { price: bigint; fee: bigint },
): boolean {
  switch (step) {
    case "accept":
      return state.provider !== null;
    case "setBudget":
      return state.budget === terms.price;
    case "allowFee":
      return state.prepaid > 0n || state.feeAllowance >= terms.fee;
    case "allowPrice":
      return state.funded || state.priceAllowance >= terms.price;
    case "prepay":
      return state.prepaid > 0n;
    case "fund":
      return state.funded;
  }
}
