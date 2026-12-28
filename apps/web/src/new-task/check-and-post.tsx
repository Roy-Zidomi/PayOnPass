"use client";

import {
  type PreflightResult,
  type SnapshotView,
  specHashOf,
  type TaskSpec,
  type TaskSpecView,
} from "@payonpass/shared";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useConnection } from "wagmi";

import { ConnectButton } from "@/components/connect";
import { TestTable } from "@/components/test-table";
import { Button, Notice, Problem } from "@/components/ui";
import { api, ApiProblem } from "@/lib/api";
import { createJob } from "@/lib/chain";
import { formatDuration } from "@/lib/format";
import { useMarket } from "@/lib/queries";
import { useSignIn } from "@/lib/session";
import type { Source } from "@/lib/source";
import { Section } from "@/jobs/section";

const PROBLEMS: Record<PreflightResult["problems"][number]["code"], string> = {
  not_found: "There is no test with this name",
  unstable: "It does not give the same result every time. Repair it first, or leave it out",
  already_passes: "It passes already, so there is nothing to fix",
  skipped: "It is skipped, so it can never pass",
  fails_before_the_change: "It fails already, so it cannot be one that has to keep passing",
  timed_out: "A run took longer than the time limit",
  test_file_not_loaded: "A test file could not be loaded",
};

/**
 * TGS-3: the tests run five times before anything is posted. The result only counts for one task, so mount this
 * again with another key when the task changes. `getSpec` returns `null` while something is missing.
 */
export function CheckAndPost({ getSpec }: { getSpec: () => TaskSpec | null }) {
  const { address } = useConnection();
  const market = useMarket();
  const signIn = useSignIn();
  const router = useRouter();
  const [stage, setStage] = useState("");

  const check = useMutation({
    mutationFn: async (spec: TaskSpec) => {
      setStage("Your wallet asks for a signature. It costs nothing");
      await signIn();
      setStage("Reading the repository");
      const { sha256 } = await readRepository(spec.repo);
      if (sha256 !== spec.repo.snapshotSha256) {
        throw new Error("The repository does not contain the files that this task describes");
      }
      setStage("Running the tests five times");
      return { spec, result: await checkSpec(spec) };
    },
  });
  const post = useMutation({
    mutationFn: async (spec: TaskSpec) => {
      if (!market) return;
      const jobId = await createJob(market, specHashOf(spec), spec.workSeconds);
      await waitForJob(jobId);
      router.push(`/jobs/${jobId}`);
    },
  });

  const spec = check.data?.spec;
  const result = check.data?.result;
  function start() {
    const next = getSpec();
    if (next) check.mutate(next);
  }
  return (
    <>
      <Section title="Check the task">
        <p className="text-soft">
          The tests run five times on the code as it is now. The ones to fix have to fail every
          time, and all others have to pass every time.
        </p>
        {!address ? (
          <ConnectButton>Connect a wallet to go on</ConnectButton>
        ) : (
          !result && (
            <div className="flex flex-wrap items-center gap-4">
              <Button busy={check.isPending} onClick={start}>
                {check.isPending ? "Checking" : "Check this task"}
              </Button>
              <p role="status" className="text-sm text-soft">
                {check.isPending && stage}
              </p>
            </div>
          )
        )}
        <Problem error={check.error} />
        {spec && result && (
          <CheckResult result={result} timeout={spec.environment.timeoutSeconds} />
        )}
      </Section>

      {address && spec && result?.ok && (
        <div className="enter">
          <Section title="Post it">
            <Notice>
              Everybody can read the task, the code at this commit, the patch and the results, and a
              chain does not forget. Do not post anything private.
            </Notice>
            <p className="text-xs text-faint">
              The contract gets the hash of exactly this task:{" "}
              <span className="font-mono break-all">{specHashOf(spec)}</span>
            </p>
            <Button
              busy={post.isPending || post.isSuccess}
              disabled={!market || market.paused}
              onClick={() => post.mutate(spec)}
            >
              {post.isPending || post.isSuccess ? "Posting" : "Post the task"}
            </Button>
            <Problem error={post.error} />
          </Section>
        </div>
      )}
    </>
  );
}

function CheckResult({ result, timeout }: { result: PreflightResult; timeout: number }) {
  return (
    <div className="enter space-y-4">
      {result.ok ? (
        <p role="status" className="font-medium">
          The task is ready to be posted
        </p>
      ) : (
        <Notice tone="problem">
          <p className="font-medium">The task cannot be posted like this</p>
          <ul className="list-disc space-y-1 ps-5 pt-1">
            {result.problems.map(({ code, test }) => (
              <li key={`${code} ${test}`}>
                {test && `${test}: `}
                {PROBLEMS[code]}
                {code === "timed_out" && ` of ${formatDuration(timeout)}`}
              </li>
            ))}
          </ul>
        </Notice>
      )}
      {result.tests.length > 0 && (
        <TestTable
          tests={result.tests}
          caption="Result of each test in each run, before the change"
          labels={{
            mustPass: "To fix, so they should fail now",
            mustNotBreak: "To keep, so they should pass now",
          }}
        />
      )}
    </div>
  );
}

/** Waits here, so that a page that is closed does not have to remember anything. The server goes on anyway. */
async function poll<T>(read: () => Promise<T>, isWaiting: (value: T) => boolean): Promise<T> {
  for (;;) {
    const value = await read();
    if (!isWaiting(value)) return value;
    await new Promise((done) => setTimeout(done, 1000));
  }
}

const isWaiting = (status: string) => status === "queued" || status === "running";

/** Stores the files of a commit on our side and lists the tests in them. */
export async function readRepository({ url, baseCommit, subdir }: Source): Promise<SnapshotView> {
  const { id } = await api<SnapshotView>("/v1/repo-snapshots", {
    method: "POST",
    body: { url, baseCommit, subdir },
  });
  const snapshot = await poll(
    () => api<SnapshotView>(`/v1/repo-snapshots/${id}`),
    ({ status }) => isWaiting(status),
  );
  if (snapshot.status === "failed") {
    throw new Error(snapshot.error ?? "The repository could not be read");
  }
  return snapshot;
}

async function checkSpec(spec: TaskSpec): Promise<PreflightResult> {
  const { specHash } = await api<TaskSpecView>("/v1/task-specs", {
    method: "POST",
    body: { spec },
  });
  // TGS-2: what is checked, what is shown and what goes on the chain is the same task.
  if (specHash !== specHashOf(spec)) {
    throw new Error("The app and its server do not agree on this task. Nothing was posted");
  }
  const { preflight } = await poll(
    () => api<TaskSpecView>(`/v1/task-specs/${specHash}`),
    (view) => isWaiting(view.preflight.status),
  );
  if (!preflight.result) throw new Error(preflight.error ?? "The tests could not be run");
  return preflight.result;
}

/** Our server reads the new block a moment later. After that the job page explains the wait itself. */
async function waitForJob(jobId: bigint): Promise<void> {
  const end = Date.now() + 15_000;
  await poll(
    () =>
      api(`/v1/jobs/${jobId}`).then(
        () => true,
        (error: unknown) => !(error instanceof ApiProblem),
      ),
    (known) => !known && Date.now() < end,
  );
}
