import { describe, expect, it } from "vitest";

import { slugify } from "../src/slugify";

describe("slugify", () => {
  it("joins words with hyphens", () => {
    expect(slugify("Hello World")).toBe("hello-world");
  });

  it("drops punctuation at the ends", () => {
    expect(slugify("  What now?! ")).toBe("what-now");
  });

  it("collapses repeated separators", () => {
    expect(slugify("a -- b __ c")).toBe("a-b-c");
  });

  it("keeps numbers", () => {
    expect(slugify("Top 10 of 2026")).toBe("top-10-of-2026");
  });

  it("keeps the letter under an accent", () => {
    expect(slugify("Crème Brûlée à Málaga")).toBe("creme-brulee-a-malaga");
  });

  it("spells out letters that have no accent form", () => {
    expect(slugify("Straße Øresund Łódź")).toBe("strasse-oresund-lodz");
  });
});
