import { describe, expect, it } from "vitest";

import { parseSource, sourceLink } from "@/lib/source";

const COMMIT = "9a00f8c0de9cbf445d6ff6696c398a22c76d1e66";
const url = "https://github.com/owner/some.name";

describe("a link to the code of a task (TGS-2)", () => {
  it.each([
    [`${url}/tree/${COMMIT}`, ""],
    [`${url}/tree/${COMMIT}/`, ""],
    [`${url}/commit/${COMMIT}`, ""],
    [`${url}.git/tree/${COMMIT}/packages/core`, "packages/core"],
    [`  ${url}/tree/${COMMIT}/packages/core/?tab=readme#top `, "packages/core"],
    [`${url}/tree/${COMMIT}/with%20space`, "with space"],
  ])("reads %s", (link, subdir) => {
    expect(parseSource(link)).toEqual({ url, baseCommit: COMMIT, subdir });
  });

  it("refuses links that can change", () => {
    expect(parseSource(url)).toBe("no_commit");
    expect(parseSource(`${url}/tree/main/packages/core`)).toBe("no_commit");
    expect(parseSource(`${url}/tree/${COMMIT.slice(0, 7)}`)).toBe("no_commit");
  });

  it.each([
    "",
    "not a link",
    `http://github.com/owner/name/tree/${COMMIT}`,
    `https://github.com.example.org/owner/name/tree/${COMMIT}`,
    `https://gitlab.com/owner/name/tree/${COMMIT}`,
    "https://github.com/owner",
  ])("refuses %j", (link) => {
    expect(parseSource(link)).toBe("not_github");
  });

  it("leads back to the same place", () => {
    const source = { url, baseCommit: COMMIT, subdir: "with space/core" };
    expect(parseSource(sourceLink(source))).toEqual(source);
    expect(sourceLink({ ...source, subdir: "" })).toBe(`${url}/tree/${COMMIT}`);
  });
});
