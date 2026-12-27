import { z } from "zod";

import { Hex32 } from "./hex.ts";

export const VERDICTS = ["pass", "fail", "invalid"] as const;
export type VoteVerdict = (typeof VERDICTS)[number];

/** Why a verifier voted the way it did. Codes, not prose, so honest verifiers hash the same bytes. */
export const REASON_CODES = [
  "patch_unavailable",
  "patch_malformed",
  "patch_does_not_apply",
  "protected_path_touched",
  "too_many_changed_lines",
  "tests_failed",
  "tests_inconsistent",
  "run_timed_out",
  "no_test_report",
  "test_file_not_loaded",
  "image_unavailable",
  "dependencies_unavailable",
  "snapshot_unavailable",
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export const TEST_RESULTS = ["passed", "failed", "skipped", "missing"] as const;
export type TestResult = (typeof TEST_RESULTS)[number];

/**
 * What a verifier saw. No durations, timestamps or messages: those differ between honest machines and would
 * split the vote (PRD 8.2).
 */
export const Evidence = z.strictObject({
  schemaVersion: z.literal("1.0"),
  specHash: Hex32,
  deliverable: Hex32,
  verdict: z.enum(VERDICTS),
  reasons: z.array(z.enum(REASON_CODES)),
  patch: z.strictObject({ changedLines: z.int().min(0), files: z.array(z.string()) }).nullable(),
  runs: z.int().min(0).max(10),
  tests: z.array(
    z.strictObject({
      name: z.string(),
      role: z.enum(["mustPass", "mustNotBreak"]),
      results: z.array(z.enum(TEST_RESULTS)),
    }),
  ),
});
export type Evidence = z.infer<typeof Evidence>;
