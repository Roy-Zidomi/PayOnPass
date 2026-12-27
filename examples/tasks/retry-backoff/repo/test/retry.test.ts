import { describe, expect, it } from "vitest";

import { retry } from "../src/retry";

function setup(failures: number) {
  const waits: number[] = [];
  let calls = 0;
  return {
    waits,
    calls: () => calls,
    task: () => {
      calls++;
      return calls <= failures ? Promise.reject(new Error(`failure ${calls}`)) : Promise.resolve("done");
    },
    options: {
      attempts: 4,
      baseDelayMs: 100,
      maxDelayMs: 250,
      sleep: (ms: number) => {
        waits.push(ms);
        return Promise.resolve();
      },
    },
  };
}

describe("retry", () => {
  it("returns at once when the first call works", async () => {
    const run = setup(0);
    await expect(retry(run.task, run.options)).resolves.toBe("done");
    expect(run.waits).toEqual([]);
  });

  it("tries again after a failure", async () => {
    const run = setup(1);
    await expect(retry(run.task, run.options)).resolves.toBe("done");
    expect(run.calls()).toBe(2);
  });

  it("doubles the wait", async () => {
    const run = setup(2);
    await retry(run.task, run.options);
    expect(run.waits).toEqual([100, 200]);
  });

  it("never waits longer than the maximum", async () => {
    const run = setup(3);
    await retry(run.task, run.options);
    expect(run.waits).toEqual([100, 200, 250]);
  });

  it("stops after the given number of calls", async () => {
    const run = setup(99);
    await expect(retry(run.task, run.options)).rejects.toThrow("failure 4");
    expect(run.calls()).toBe(4);
  });

  it("does not wait after the last failure", async () => {
    const run = setup(99);
    await expect(retry(run.task, run.options)).rejects.toThrow();
    expect(run.waits).toHaveLength(3);
  });
});
