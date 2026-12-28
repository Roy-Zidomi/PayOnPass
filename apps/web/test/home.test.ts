import { formatUsdc } from "@payonpass/shared";
import { describe, expect, it } from "vitest";

import { OUTCOMES, PAID, returned } from "@/home/outcomes";
import { ENDINGS, scenesOf } from "@/home/story";

describe("the simulation on the landing page", () => {
  it.each(ENDINGS.map(({ id }) => id))("never loses or invents money when %s", (ending) => {
    for (const { balances } of scenesOf(ending)) {
      expect(Object.values(balances).reduce((sum, amount) => sum + amount, 0n)).toBe(0n);
    }
    expect(scenesOf(ending).at(-1)?.balances.contract).toBe(0n);
  });

  it("ends like the example in PRD 8.4", () => {
    const last = (ending: (typeof ENDINGS)[number]["id"]) => scenesOf(ending).at(-1)?.balances;
    expect(last("passes")).toEqual({
      client: -51_500_000n,
      contract: 0n,
      agent: 49_000_000n,
      platform: 1_000_000n,
      verifiers: 1_500_000n,
    });
    expect(last("fails")).toMatchObject({ client: -1_500_000n, verifiers: 1_500_000n });
    expect(last("down")).toMatchObject({ client: 0n, verifiers: 0n });
  });
});

describe("the table of outcomes on the landing page (PRD 6.2)", () => {
  it("gives back what the contract gives back", () => {
    expect(PAID).toBe(51_500_000n);
    expect(OUTCOMES.map(({ event, votes }) => [event, formatUsdc(returned(votes))])).toEqual([
      ["The patch passes your tests", "0.00"],
      ["The patch fails", "50.00"],
      ["The agent hands in nothing", "51.50"],
      ["The patch cannot be downloaded", "50.00"],
      ["The tests cannot run at all", "50.00"],
      ["The verifiers do not agree", "51.50"],
      ["Every server of this app is gone", "51.50"],
    ]);
  });
});
