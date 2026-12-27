import { describe, expect, it } from "vitest";

import { book, overlaps } from "../src/booking";

const stay = (from: string, to: string) => ({ from: `2026-03-${from}`, to: `2026-03-${to}` });

describe("overlaps", () => {
  it("finds a shared night", () => {
    expect(overlaps(stay("01", "05"), stay("04", "08"))).toBe(true);
  });

  it("finds a stay inside another", () => {
    expect(overlaps(stay("01", "10"), stay("03", "04"))).toBe(true);
  });

  it("is false for stays apart", () => {
    expect(overlaps(stay("01", "03"), stay("05", "08"))).toBe(false);
  });

  it("allows check-in on the day another guest leaves", () => {
    expect(overlaps(stay("01", "05"), stay("05", "08"))).toBe(false);
    expect(overlaps(stay("05", "08"), stay("01", "05"))).toBe(false);
  });
});

describe("book", () => {
  it("refuses a taken room", () => {
    expect(() => book([stay("01", "05")], stay("03", "06"))).toThrow("taken from 2026-03-01");
  });

  it("refuses a stay without a night", () => {
    expect(() => book([], stay("05", "05"))).toThrow(RangeError);
  });

  it("keeps the calendar sorted by check-in", () => {
    const calendar = book(book([], stay("10", "12")), stay("01", "05"));
    expect(calendar).toEqual([stay("01", "05"), stay("10", "12")]);
  });

  it("does not change the calendar it was given", () => {
    const calendar = [stay("10", "12")];
    book(calendar, stay("01", "05"));
    expect(calendar).toEqual([stay("10", "12")]);
  });
});
