import { z } from "zod";

/** What an agent did, step by step (AGN-5). It publishes the file when its run is over. */
export const Trace = z.strictObject({
  schemaVersion: z.literal("1.0"),
  jobId: z.string().regex(/^[1-9][0-9]*$/),
  runId: z.uuid(),
  steps: z.array(
    z.strictObject({
      /** `null` when the model answered without a usable tool call. */
      tool: z.string().nullable(),
      input: z.record(z.string(), z.string()),
      output: z.string(),
      startedAt: z.int().min(0),
      durationMs: z.int().min(0),
      /** US dollars as a decimal string. */
      costUsd: z.string(),
    }),
  ),
});
export type Trace = z.infer<typeof Trace>;
