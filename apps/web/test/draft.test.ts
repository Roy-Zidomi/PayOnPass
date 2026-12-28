import { describe, expect, it } from "vitest";

import { type Draft, newDraft, patternsFor, specFrom } from "@/new-task/draft";

const SOURCE = {
  url: "https://github.com/owner/name",
  baseCommit: "9a00f8c0de9cbf445d6ff6696c398a22c76d1e66",
  subdir: "",
};
const TESTS = [
  { name: "cart > adds up lines", status: "passed" },
  { name: "cart > rounds once", status: "failed" },
  { name: "stock > counts", status: "passed" },
  { name: "stock > is slow", status: "skipped" },
  { name: "works", status: "passed" },
] as const;
const SNAPSHOT = { sha256: "ab".repeat(32), tests: [...TESTS] };
const filled = (changes: Partial<Draft> = {}): Draft => ({
  ...newDraft([...TESTS]),
  title: "Round the discount once",
  description: "Totals are off by a few cents.",
  ...changes,
});

/** The same rule as `matches` in the runner. */
const covers = (pattern: string, name: string) =>
  new RegExp(
    `^${pattern
      .split("*")
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join("[^]*")}$`,
  ).test(name);

describe("choosing the tests of a task (TGS-3)", () => {
  it("starts with every failing test to fix and every passing test to keep", () => {
    const { spec } = specFrom(SOURCE, SNAPSHOT, filled());
    expect(spec?.tests.mustPass).toEqual(["cart > rounds once"]);
    // The skipped test must not be covered, or the check would report it.
    expect(spec?.tests.mustNotBreak).toEqual(["cart > *", "stock > counts", "works"]);
  });

  it("covers all tests that count and none of the others", () => {
    const keep = ["a > 1", "a > 2", "b > 1", "c", "d > x > 1"];
    const fix = ["a > 3", "d > y"];
    const out = ["b > 2", "e"];
    const patterns = patternsFor(keep, { fix, out });
    for (const name of keep) expect(patterns.some((pattern) => covers(pattern, name))).toBe(true);
    for (const name of out) expect(patterns.some((pattern) => covers(pattern, name))).toBe(false);
  });

  it("uses one pattern when nothing is left out", () => {
    expect(patternsFor(["a > 1", "b"], { fix: ["a > 2"], out: [] })).toEqual(["*"]);
    expect(patternsFor([], { fix: ["a > 2"], out: [] })).toEqual([]);
  });

  it("asks for at least one test to fix", () => {
    const chosen = new Set(["cart > adds up lines"]);
    const { spec, problems } = specFrom(SOURCE, SNAPSHOT, filled({ chosen }));
    expect(spec).toBeNull();
    expect(problems).toEqual({ chosen: "Choose between 1 and 50 failing tests" });
  });

  it("says when too many tests would have to be listed one by one", () => {
    const tests = Array.from({ length: 60 }, (_, index) => ({
      name: `test ${index}`,
      status: "passed" as const,
    }));
    const snapshot = {
      ...SNAPSHOT,
      tests: [...tests, { name: "broken", status: "failed" as const }, TESTS[3]],
    };
    const { problems } = specFrom(SOURCE, snapshot, {
      ...newDraft(snapshot.tests),
      title: "Repair the broken test",
      description: "It fails.",
    });
    expect(problems?.chosen).toMatch(/At most 50/);
  });
});

describe("the task that goes on the chain (TGS-2)", () => {
  it("is made of what the client typed in", () => {
    const { spec } = specFrom(
      SOURCE,
      SNAPSHOT,
      filled({ title: "  Round the discount once ", protectedPaths: "test/**\n\n  a.ts  \n" }),
    );
    expect(spec).toMatchObject({
      title: "Round the discount once",
      repo: { ...SOURCE, snapshotSha256: SNAPSHOT.sha256 },
      constraints: { protectedPaths: ["test/**", "a.ts"], maxChangedLines: 200 },
      environment: { network: false, timeoutSeconds: 120 },
    });
  });

  it("names every field with a problem", () => {
    const { problems } = specFrom(
      SOURCE,
      SNAPSHOT,
      filled({
        title: "Short",
        description: " ",
        protectedPaths: "../secrets",
        maxChangedLines: "1.5",
        timeoutSeconds: "soon",
      }),
    );
    expect(Object.keys(problems ?? {}).sort()).toEqual([
      "description",
      "maxChangedLines",
      "protectedPaths",
      "timeoutSeconds",
      "title",
    ]);
  });

  it("does not blame the client for a problem on our side", () => {
    expect(() => specFrom(SOURCE, { ...SNAPSHOT, sha256: null }, filled())).toThrow(
      /snapshotSha256/,
    );
  });
});
