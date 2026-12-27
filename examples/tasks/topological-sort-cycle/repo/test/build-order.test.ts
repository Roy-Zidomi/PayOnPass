import { describe, expect, it } from "vitest";

import { buildOrder } from "../src/build-order";

describe("buildOrder", () => {
  it("puts dependencies first", () => {
    expect(buildOrder({ app: ["ui", "core"], ui: ["core"], core: [] })).toEqual(["core", "ui", "app"]);
  });

  it("includes packages that are only mentioned as a dependency", () => {
    expect(buildOrder({ app: ["core"] })).toEqual(["core", "app"]);
  });

  it("lists a shared dependency once", () => {
    expect(buildOrder({ a: ["shared"], b: ["shared"] })).toEqual(["shared", "a", "b"]);
  });

  it("returns nothing for an empty graph", () => {
    expect(buildOrder({})).toEqual([]);
  });

  it("refuses a package that needs itself", () => {
    expect(() => buildOrder({ a: ["a"] })).toThrow("cycle: a > a");
  });

  it("names the packages in a cycle", () => {
    expect(() => buildOrder({ app: ["a"], a: ["b"], b: ["c"], c: ["a"] })).toThrow("cycle: a > b > c > a");
  });
});
