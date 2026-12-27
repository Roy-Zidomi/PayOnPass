import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { recoverTypedDataAddress } from "viem";

import {
  canonicalJson,
  Evidence,
  formatUsdc,
  offerTypedData,
  type OpenedVote,
  parseUsdc,
  requireSupportedChain,
  resultHashOf,
  settle,
  specHashOf,
  TaskSpec,
  type VoteVerdict,
} from "../src/index.ts";

const root = resolve(import.meta.dirname, "../../..");
const readJson = (path: string): unknown => JSON.parse(readFileSync(resolve(root, path), "utf8"));

describe("canonical JSON", () => {
  const { cases } = readJson("packages/shared/vectors/canonical.json") as {
    cases: { value: unknown; canonical: string; keccak256: string; sha256: string }[];
  };

  it.each(cases)("TGS2 hashes the same bytes as Python: $canonical", (vector) => {
    expect(canonicalJson(vector.value)).toBe(vector.canonical);
    expect(specHashOf(vector.value)).toBe(vector.keccak256);
    expect(resultHashOf(vector.value)).toBe(vector.sha256);
  });

  it("refuses values that JSON cannot carry", () => {
    expect(() => canonicalJson(undefined)).toThrow(TypeError);
    expect(() => canonicalJson({ amount: Number.NaN })).toThrow();
    expect(() => canonicalJson({ amount: 1n })).toThrow();
  });
});

describe("task specification", () => {
  const spec = readJson("examples/tasks/cart-discount/task.json") as TaskSpec;

  it("TGS2 accepts a sample task", () => {
    expect(TaskSpec.parse(spec)).toEqual(spec);
  });

  it.each([
    ["another host", { repo: { ...spec.repo, url: "https://gitlab.com/a/b" } }],
    ["a branch instead of a commit", { repo: { ...spec.repo, baseCommit: "main" } }],
    ["a folder outside the repo", { repo: { ...spec.repo, subdir: "../x" } }],
    ["network access", { environment: { ...spec.environment, network: true } }],
    ["an image outside the list", { environment: { ...spec.environment, image: "evil/node" } }],
    ["a shell command", { tests: { ...spec.tests, command: "npx vitest run && curl x" } }],
    ["no target test", { tests: { ...spec.tests, mustPass: [] } }],
    ["unknown fields", { reward: 5 }],
  ])("TGS2 refuses %s", (_, change) => {
    expect(TaskSpec.safeParse({ ...spec, ...change }).success).toBe(false);
  });
});

describe("evidence", () => {
  it("has no room for durations or messages", () => {
    const evidence = {
      schemaVersion: "1.0",
      specHash: `0x${"1".repeat(64)}`,
      deliverable: `0x${"2".repeat(64)}`,
      verdict: "pass",
      reasons: [],
      patch: { changedLines: 1, files: ["a.ts"] },
      runs: 3,
      tests: [{ name: "a", role: "mustPass", results: ["passed", "passed", "passed"] }],
    };
    expect(Evidence.safeParse(evidence).success).toBe(true);
    expect(Evidence.safeParse({ ...evidence, durationMs: 12 }).success).toBe(false);
  });
});

describe("settlement", () => {
  const vectors = readJson("packages/shared/vectors/settlement.json") as {
    params: {
      budget: number;
      platformFeeBps: number;
      feePerVote: number;
      panelSize: number;
      quorum: number;
    };
    count: number;
    scenarios: {
      id: string;
      votes: string[];
      outcome: string;
      delta: Record<"client" | "agent" | "platform" | "verifiers", number>;
    }[];
  };
  const terms = {
    budget: BigInt(vectors.params.budget),
    platformFeeBps: BigInt(vectors.params.platformFeeBps),
    feePerVote: BigInt(vectors.params.feePerVote),
    panelSize: vectors.params.panelSize,
    quorum: vectors.params.quorum,
  };
  const parse = (vote: string): OpenedVote => {
    if (vote === "silent") return null;
    const [verdict = "", resultHash = ""] = vote.split("/");
    return { verdict: verdict as VoteVerdict, resultHash };
  };

  it("covers every scenario in the file", () => {
    expect(vectors.scenarios).toHaveLength(vectors.count);
  });

  it.each(vectors.scenarios)("PRD84 $id", ({ votes, outcome, delta }) => {
    const result = settle(terms, votes.length === 0 ? null : votes.map(parse));
    expect(result.outcome).toBe(outcome);
    expect(result.delta).toEqual({
      client: BigInt(delta.client),
      agent: BigInt(delta.agent),
      platform: BigInt(delta.platform),
      verifiers: BigInt(delta.verifiers),
    });
    const { client, agent, platform, verifiers } = result.delta;
    expect(client + agent + platform + verifiers).toBe(0n);
  });
});

describe("money", () => {
  it.each([
    [0n, "0.00"],
    [1n, "0.000001"],
    [500_000n, "0.50"],
    [50_000_000n, "50.00"],
    [1_234_567_890n, "1,234.56789"],
    [-1_500_000n, "\u22121.50"],
  ])("formats %s as %s", (amount, text) => {
    expect(formatUsdc(amount)).toBe(text);
  });

  it.each([
    ["50", 50_000_000n],
    ["0.5", 500_000n],
    [" 12.345678 ", 12_345_678n],
    ["0.1234567", null],
    ["1e3", null],
    ["-5", null],
    ["1,000", null],
    ["", null],
  ])("parses %j as %s", (text, amount) => {
    expect(parseUsdc(text)).toBe(amount);
  });
});

describe("offers", () => {
  // The first well-known Anvil account. Its key is public and worth nothing.
  const signer = privateKeyToAccount(
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  );
  const hook = "0x5FbDB2315678afecb367f032d93F642f64180aa3";
  const offer = {
    jobId: 7n,
    specHash: `0x${"ab".repeat(32)}` as const,
    provider: signer.address,
    price: 50_000_000n,
    workSeconds: 3600n,
    expiresAt: 1_800_000_000n,
  };

  it("PNW2 a signature is only good for one chain, one contract and one price", async () => {
    const signature = await signer.signTypedData(offerTypedData(84532, hook, offer));
    const recover = (chainId: number, contract: `0x${string}`, message: typeof offer) =>
      recoverTypedDataAddress({ ...offerTypedData(chainId, contract, message), signature });
    await expect(recover(84532, hook, offer)).resolves.toBe(signer.address);
    await expect(recover(31337, hook, offer)).resolves.not.toBe(signer.address);
    await expect(recover(84532, signer.address, offer)).resolves.not.toBe(signer.address);
    await expect(recover(84532, hook, { ...offer, price: 1n })).resolves.not.toBe(signer.address);
  });
});

describe("chains", () => {
  it("runs on test networks only", () => {
    expect(requireSupportedChain(84532)).toBe(84532);
    expect(() => requireSupportedChain(1)).toThrow("test networks only");
    expect(() => requireSupportedChain(8453)).toThrow("test networks only");
  });
});
