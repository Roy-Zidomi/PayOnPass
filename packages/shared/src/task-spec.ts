import { z } from "zod";

/**
 * Runner images the market accepts. An image chosen by a client could be deleted after the work is
 * delivered, which would turn a paid job into an INVALID one (docs/decisions/0004).
 */
export const RUNNER_IMAGES = {
  "docker.io/library/node": {
    tag: "24.24.0-bookworm-slim",
    digest: "sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202",
  },
} as const;

export const DEFAULT_IMAGE = "docker.io/library/node";

/** A test name such as `cart > applies the discount`. `*` stands for any run of characters. */
const TestPattern = z
  .string()
  .min(1)
  .max(300)
  .refine((value) => value === value.trim(), "must not start or end with a space");

/** Repo path or glob relative to `repo.subdir`. `*` stays inside a folder, `**` crosses folders. */
const PathPattern = z
  .string()
  .min(1)
  .max(200)
  .regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\\\0]+$/, "must be a relative path without ..");

const RelativeDir = z
  .string()
  .max(200)
  .regex(
    /^$|^(?!\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*\/\/)[^\\\0]*[^/\\\0]$/,
    "must be a relative folder or empty",
  );

export const TaskSpec = z.strictObject({
  schemaVersion: z.literal("1.0"),
  type: z.literal("code.fix"),
  title: z.string().min(8).max(120),
  description: z.string().min(1).max(4000),
  repo: z.strictObject({
    url: z
      .string()
      .regex(
        /^https:\/\/github\.com\/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/,
        "expected https://github.com/owner/name",
      )
      .refine((url) => !url.endsWith(".git"), "leave out the .git suffix"),
    baseCommit: z.string().regex(/^[0-9a-f]{40}$/, "expected a full 40 digit commit hash"),
    subdir: RelativeDir,
    snapshotSha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  environment: z.strictObject({
    image: z.enum(Object.keys(RUNNER_IMAGES) as [keyof typeof RUNNER_IMAGES]),
    imageDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    packageManager: z.literal("npm"),
    timeoutSeconds: z.int().min(10).max(300),
    cpu: z.int().min(1).max(4),
    memoryMb: z.int().min(256).max(4096),
    network: z.literal(false),
  }),
  tests: z.strictObject({
    /** Runs without a shell. The runner adds the flags that make Vitest write a JSON report. */
    command: z
      .string()
      .max(300)
      .regex(/^[\w./:=@-]+(?: [\w./:=@-]+)*$/, "expected a plain command such as npx vitest run"),
    mustPass: z.array(TestPattern).min(1).max(50),
    mustNotBreak: z.array(TestPattern).max(50),
  }),
  constraints: z.strictObject({
    protectedPaths: z.array(PathPattern).min(1).max(50),
    maxChangedLines: z.int().min(1).max(5000),
  }),
  workSeconds: z.int().min(60).max(86_400),
});
export type TaskSpec = z.infer<typeof TaskSpec>;
