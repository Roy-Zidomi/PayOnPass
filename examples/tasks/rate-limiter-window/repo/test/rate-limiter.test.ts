import { describe, expect, it } from "vitest";

import { RateLimiter } from "../src/rate-limiter";

function setup(limit: number, windowMs: number) {
  let time = 0;
  const limiter = new RateLimiter(limit, windowMs, () => time);
  return (at: number, key = "client") => {
    time = at;
    return limiter.allow(key);
  };
}

describe("RateLimiter", () => {
  it("allows calls up to the limit", () => {
    const call = setup(2, 1000);
    expect([call(0), call(1), call(2)]).toEqual([true, true, false]);
  });

  it("counts every key on its own", () => {
    const call = setup(1, 1000);
    expect([call(0, "a"), call(0, "b"), call(0, "a")]).toEqual([true, true, false]);
  });

  it("allows calls again after the window", () => {
    const call = setup(1, 1000);
    expect([call(0), call(999), call(1000)]).toEqual([true, false, true]);
  });

  it("does not allow a double burst across a window edge", () => {
    const call = setup(2, 1000);
    expect([call(0), call(900), call(1000), call(1100)]).toEqual([true, true, true, false]);
  });

  it("does not count refused calls", () => {
    const call = setup(1, 1000);
    expect([call(0), call(500), call(1000), call(1500), call(2000)]).toEqual([
      true,
      false,
      true,
      false,
      true,
    ]);
  });
});
