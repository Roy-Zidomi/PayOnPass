import { describe, expect, it } from "vitest";

import { parseQuery } from "../src/query";

describe("parseQuery", () => {
  it("reads keys and values", () => {
    expect(parseQuery("?a=1&b=two")).toEqual({ a: "1", b: "two" });
  });

  it("returns nothing for empty text", () => {
    expect(parseQuery("")).toEqual({});
  });

  it("reads a key without a value", () => {
    expect(parseQuery("debug&a=1")).toEqual({ debug: "", a: "1" });
  });

  it("decodes escaped characters", () => {
    expect(parseQuery("city=S%C3%A3o%20Paulo")).toEqual({ city: "São Paulo" });
  });

  it("collects repeated keys in order", () => {
    expect(parseQuery("tag=a&tag=b&x=1&tag=c")).toEqual({ tag: ["a", "b", "c"], x: "1" });
  });

  it("reads a plus sign as a space", () => {
    expect(parseQuery("q=red+shoes&sum=1%2B1")).toEqual({ q: "red shoes", sum: "1+1" });
  });

  it("keeps equals signs in the value", () => {
    expect(parseQuery("token=abc==&next=/a?b=c")).toEqual({ token: "abc==", next: "/a?b=c" });
  });
});
