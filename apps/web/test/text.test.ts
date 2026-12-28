import {
  agenticCommerceAbi,
  marketHookAbi,
  testUsdcAbi,
  verificationCourtAbi,
} from "@payonpass/shared";
import { LOCAL_ACCOUNTS } from "@payonpass/shared/testing";
import {
  type Abi,
  BaseError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  UserRejectedRequestError,
} from "viem";
import { describe, expect, it } from "vitest";

import { parseDiff } from "@/lib/diff";
import { explain, REFUSALS } from "@/lib/explain";
import { formatDollars, formatDuration, plural, shortHex } from "@/lib/format";
import { LOCAL_WALLETS } from "@/lib/local-wallet";

describe("numbers and times", () => {
  it.each([
    [0, "0 s"],
    [59, "59 s"],
    [60, "1 min"],
    [3_599, "59 min"],
    [3_600, "1 h"],
    [7_980, "2 h 13 min"],
    [86_400, "1 day"],
    [90_000, "1 day 1 h"],
    [200_000, "2 days 7 h"],
    [-5, "0 s"],
  ])("%d seconds are %s", (seconds, text) => {
    expect(formatDuration(seconds)).toBe(text);
  });

  it.each([
    ["0", "$0.00"],
    ["0.000000000", "$0.00"],
    ["0.000012345", "less than $0.0001"],
    ["0.012345678", "$0.0123"],
    ["2.5", "$2.50"],
  ])("a run for %s costs %s", (amount, text) => {
    expect(formatDollars(amount)).toBe(text);
  });

  it("shortens hashes and counts things", () => {
    expect(shortHex(LOCAL_ACCOUNTS.client)).toBe("0x7099\u202679c8");
    expect([plural(1, "test"), plural(2, "test")]).toEqual(["1 test", "2 tests"]);
  });
});

describe("explaining a refusal", () => {
  const abi: Abi = [
    ...agenticCommerceAbi,
    ...marketHookAbi,
    ...verificationCourtAbi,
    ...testUsdcAbi,
  ];
  const refusal = (errorName: string) => {
    const cause = new ContractFunctionRevertedError({
      abi,
      data: encodeErrorResult({ abi, errorName, args: [] }),
      functionName: "fund",
    });
    return new ContractFunctionExecutionError(cause, {
      abi,
      functionName: "fund",
      args: [1n, 50_000_000n, "0x"],
    });
  };

  it("only knows errors that the contracts have", () => {
    const known = new Set(abi.flatMap((entry) => (entry.type === "error" ? [entry.name] : [])));
    expect(Object.keys(REFUSALS).filter((name) => !known.has(name))).toEqual([]);
  });

  it("puts the reason of a contract into words", () => {
    expect(explain(refusal("NotExpiredYet"))).toBe(REFUSALS.NotExpiredYet);
    expect(explain(refusal("OfferExpired"))).toBe(REFUSALS.OfferExpired);
  });

  it("knows when a person said no", () => {
    const declined = new BaseError("failed", {
      cause: new UserRejectedRequestError(new Error("denied")),
    });
    expect(explain(declined)).toBe("You declined it in your wallet");
  });

  it("keeps messages that are written for people", () => {
    expect(explain(new Error("Connect a wallet first"))).toBe("Connect a wallet first");
    expect(explain("?")).toBe("Something went wrong");
  });
});

describe("showing a patch", () => {
  it("splits it into files and lines", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1..2 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,2 @@",
      " same",
      "--- old",
      "+++ new",
      "diff --git a/b.ts b/b.ts",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/b.ts",
      "@@ -0,0 +1 @@",
      "+line",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    expect(parseDiff(patch)).toEqual([
      {
        path: "src/a.ts",
        added: 1,
        removed: 1,
        lines: [
          { kind: "place", text: "@@ -1,2 +1,2 @@" },
          { kind: "same", text: "same" },
          { kind: "removed", text: "-- old" },
          { kind: "added", text: "++ new" },
        ],
      },
      {
        path: "b.ts",
        added: 1,
        removed: 0,
        lines: [
          { kind: "place", text: "@@ -0,0 +1 @@" },
          { kind: "added", text: "line" },
        ],
      },
    ]);
    expect(parseDiff("nothing like a patch")).toEqual([]);
  });
});

describe("the wallets of the local chain", () => {
  it("are the accounts that the chain unlocks", () => {
    expect(LOCAL_WALLETS.map(({ address }) => address)).toEqual([
      LOCAL_ACCOUNTS.client,
      LOCAL_ACCOUNTS.stranger,
    ]);
  });
});
