import { describe, expect, it } from "vitest";

import { subtotal, total } from "../src/cart";

const lines = [
  { sku: "pen", unitPrice: 199, quantity: 3 },
  { sku: "ink", unitPrice: 1250, quantity: 1 },
];

describe("cart", () => {
  it("adds up lines", () => {
    expect(subtotal(lines)).toBe(1847);
  });

  it("returns the subtotal without a discount", () => {
    expect(total(lines)).toBe(1847);
  });

  it("is zero when empty", () => {
    expect(total([], { kind: "percent", value: 50 })).toBe(0);
  });

  it("applies a fixed discount", () => {
    expect(total(lines, { kind: "fixed", cents: 347 })).toBe(1500);
  });

  it("rounds a percentage once, on the whole cart", () => {
    // 45 cents less 10% is 40.5. Rounding each item first would give 45.
    expect(total([{ sku: "clip", unitPrice: 5, quantity: 9 }], { kind: "percent", value: 10 })).toBe(41);
  });

  it("never goes below zero", () => {
    expect(total(lines, { kind: "fixed", cents: 5000 })).toBe(0);
  });
});
