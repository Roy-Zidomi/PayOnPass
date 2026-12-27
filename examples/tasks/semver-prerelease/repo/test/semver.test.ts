import { describe, expect, it } from "vitest";

import { compareVersions } from "../src/semver";

function sorted(...versions: string[]) {
  return versions.toSorted(compareVersions);
}

describe("compareVersions", () => {
  it("compares numbers as numbers", () => {
    expect(sorted("1.10.0", "1.9.0", "2.0.0", "1.9.11")).toEqual(["1.9.0", "1.9.11", "1.10.0", "2.0.0"]);
  });

  it("treats equal versions as equal", () => {
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
  });

  it("ignores build metadata", () => {
    expect(compareVersions("1.2.3+build.5", "1.2.3")).toBe(0);
  });

  it("rejects text that is not a version", () => {
    expect(() => compareVersions("1.2", "1.2.3")).toThrow(TypeError);
  });

  it("puts a prerelease before its release", () => {
    expect(sorted("1.0.0", "1.0.0-rc.1")).toEqual(["1.0.0-rc.1", "1.0.0"]);
  });

  it("compares numeric identifiers as numbers", () => {
    expect(sorted("1.0.0-beta.11", "1.0.0-beta.2")).toEqual(["1.0.0-beta.2", "1.0.0-beta.11"]);
  });

  it("follows the order given on semver.org", () => {
    const order = [
      "1.0.0-alpha",
      "1.0.0-alpha.1",
      "1.0.0-alpha.beta",
      "1.0.0-beta",
      "1.0.0-beta.2",
      "1.0.0-beta.11",
      "1.0.0-rc.1",
      "1.0.0",
    ];
    expect(sorted(...order.toReversed())).toEqual(order);
  });
});
