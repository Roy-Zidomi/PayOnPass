import { DEFAULT_IMAGE, RUNNER_IMAGES, type SnapshotView, TaskSpec } from "@payonpass/shared";

import type { Source } from "@/lib/source";

/** What the client fills in for a repository of their own. */
export interface Draft {
  title: string;
  description: string;
  /** Tests that count: failing ones that have to pass, and passing ones that have to stay that way. */
  chosen: ReadonlySet<string>;
  /** One path per line. */
  protectedPaths: string;
  maxChangedLines: string;
  workSeconds: number;
  timeoutSeconds: string;
}

export type DraftField = Exclude<keyof Draft, "workSeconds">;

const PROTECTED_PATHS = [
  "**/*.test.*",
  "**/*.spec.*",
  "test/**",
  "tests/**",
  "**/__tests__/**",
  "vitest.config.*",
  "package.json",
  "package-lock.json",
];

type Tests = NonNullable<SnapshotView["tests"]>;

/** Failing tests are what a client usually comes with, so they start out as the ones to fix. */
export function newDraft(tests: Tests): Draft {
  return {
    title: "",
    description: "",
    chosen: new Set(tests.filter(({ status }) => status !== "skipped").map(({ name }) => name)),
    protectedPaths: PROTECTED_PATHS.join("\n"),
    maxChangedLines: "200",
    workSeconds: 3600,
    timeoutSeconds: "120",
  };
}

/**
 * Patterns for the tests that have to keep passing. A skipped or left out test must not be covered by one, because
 * the check would then find a test that does not pass.
 */
export function patternsFor(
  keep: readonly string[],
  others: { fix: readonly string[]; out: readonly string[] },
): string[] {
  if (keep.length === 0) return [];
  if (others.out.length === 0) return ["*"];
  const groupOf = (name: string) => {
    const end = name.indexOf(" > ");
    return end === -1 ? null : name.slice(0, end);
  };
  const broken = new Set(others.out.map(groupOf));
  return [
    ...new Set(
      keep.map((name) => {
        const group = groupOf(name);
        return group === null || broken.has(group) ? name : `${group} > *`;
      }),
    ),
  ];
}

const PROBLEMS: Record<string, [DraftField, string]> = {
  title: ["title", "Write between 8 and 120 characters"],
  description: ["description", "Write between 1 and 4,000 characters"],
  "tests.mustPass": ["chosen", "Choose between 1 and 50 failing tests"],
  "tests.mustNotBreak": [
    "chosen",
    "At most 50 passing tests can be listed one by one. Keep all of them, or leave out whole groups",
  ],
  "constraints.protectedPaths": [
    "protectedPaths",
    "Write between 1 and 50 paths, one per line, relative to the folder of the task",
  ],
  "constraints.maxChangedLines": ["maxChangedLines", "Write a whole number from 1 to 5,000"],
  "environment.timeoutSeconds": ["timeoutSeconds", "Write a whole number from 10 to 300"],
};

export type Problems = Partial<Record<DraftField, string>>;

/** The task as it goes on the chain, or what is wrong with the draft. */
export function specFrom(
  source: Source,
  snapshot: Pick<SnapshotView, "sha256" | "tests">,
  draft: Draft,
): { spec: TaskSpec; problems: null } | { spec: null; problems: Problems } {
  const tests = snapshot.tests ?? [];
  const names = (choose: (test: Tests[number]) => boolean) =>
    tests.filter(choose).map(({ name }) => name);
  const fix = names(({ name, status }) => status === "failed" && draft.chosen.has(name));
  const keep = names(({ name, status }) => status === "passed" && draft.chosen.has(name));
  const out = names(({ name, status }) => status === "skipped" || !draft.chosen.has(name));
  const image = DEFAULT_IMAGE;
  const { success, data, error } = TaskSpec.safeParse({
    schemaVersion: "1.0",
    type: "code.fix",
    title: draft.title.trim(),
    description: draft.description.trim(),
    repo: { ...source, snapshotSha256: snapshot.sha256 },
    environment: {
      image,
      imageDigest: RUNNER_IMAGES[image].digest,
      packageManager: "npm",
      timeoutSeconds: Number(draft.timeoutSeconds),
      cpu: 2,
      memoryMb: 2048,
      network: false,
    },
    tests: {
      command: "npx vitest run",
      mustPass: fix,
      mustNotBreak: patternsFor(keep, { fix, out }),
    },
    constraints: {
      protectedPaths: draft.protectedPaths
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean),
      maxChangedLines: Number(draft.maxChangedLines),
    },
    workSeconds: draft.workSeconds,
  });
  if (success) return { spec: data, problems: null };
  const problems: Problems = {};
  for (const { path, message } of error.issues) {
    const known = PROBLEMS[path.slice(0, 2).join(".")] ?? PROBLEMS[String(path[0])];
    // Everything else was not typed in by the client.
    if (!known) throw new Error(`The task cannot be described: ${path.join(".")} ${message}`);
    problems[known[0]] ??= known[1];
  }
  return { spec: null, problems };
}
