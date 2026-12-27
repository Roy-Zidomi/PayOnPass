import { describe, expect, it } from "vitest";

import { parseCsv } from "../src/csv";

describe("parseCsv", () => {
  it("splits rows and fields", () => {
    expect(parseCsv("a,b\nc,d")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("returns no rows for empty text", () => {
    expect(parseCsv("")).toEqual([]);
  });

  it("keeps empty fields", () => {
    expect(parseCsv("a,,c")).toEqual([["a", "", "c"]]);
  });

  it("accepts Windows line endings and a final newline", () => {
    expect(parseCsv("a,b\r\nc,d\r\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("keeps commas inside quotes", () => {
    expect(parseCsv('name,city\n"Doe, Jane",Oslo')).toEqual([
      ["name", "city"],
      ["Doe, Jane", "Oslo"],
    ]);
  });

  it("reads a doubled quote as one quote", () => {
    expect(parseCsv('"say ""hi""",ok')).toEqual([['say "hi"', "ok"]]);
  });

  it("keeps line breaks inside quotes", () => {
    expect(parseCsv('"line 1\nline 2",b')).toEqual([["line 1\nline 2", "b"]]);
  });
});
