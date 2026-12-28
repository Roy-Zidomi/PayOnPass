"use client";

import { formatUsdc, type JobSummary } from "@payonpass/shared";
import Link from "next/link";

import { LoadProblem } from "@/components/load-problem";
import { Punch } from "@/components/punch";
import { Button, ButtonLink, Placeholder } from "@/components/ui";
import { useNow } from "@/lib/clock";
import { cx } from "@/lib/cx";
import { formatDuration, shortHex } from "@/lib/format";
import { describeJob } from "@/lib/job";
import { type JobFilter, useAgents, useJobs } from "@/lib/queries";

const COLUMNS = "sm:grid-cols-[1.75rem_minmax(0,1fr)_13rem_8rem_7rem]";

/** Newest jobs first. With `short`, only the first few and no way to load more. */
export function JobList({
  filter = {},
  short = false,
  empty = "No jobs here yet",
}: {
  filter?: JobFilter;
  short?: boolean;
  empty?: string;
}) {
  const { data, error, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = useJobs(
    filter,
    short ? 5 : 20,
  );
  if (error && !data) return <LoadProblem error={error} retry={refetch} />;
  if (!data) return <ListPlaceholder rows={short ? 3 : 6} />;
  const jobs = data.pages.flatMap((page) => page.jobs);
  if (jobs.length === 0) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-card p-6">
        <p className="text-soft">{empty}</p>
        <ButtonLink href="/jobs/new" look="secondary">
          Post a task
        </ButtonLink>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <JobRows jobs={jobs} />
      {!short && hasNextPage && (
        <Button look="secondary" busy={isFetchingNextPage} onClick={() => void fetchNextPage()}>
          Show older jobs
        </Button>
      )}
    </div>
  );
}

export function JobRows({ jobs }: { jobs: readonly JobSummary[] }) {
  const now = useNow();
  const names = useAgents().data?.agents;
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
      {jobs.map((job) => {
        const { label, punch, money } = describeJob(job);
        const agent = names?.find(({ wallet }) => wallet === job.provider)?.name;
        const amount = job.price ?? (job.budget === "0" ? null : job.budget);
        return (
          <li key={job.jobId}>
            <Link
              href={`/jobs/${job.jobId}`}
              className={cx(
                "grid grid-cols-[1.75rem_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-4 transition-colors hover:bg-page focus-visible:-outline-offset-2 sm:px-5",
                COLUMNS,
              )}
            >
              <Punch face={punch} size={28} />
              <span className="min-w-0">
                <span className="line-clamp-2 font-medium sm:line-clamp-1">
                  {job.title ?? "Untitled task"}
                </span>
                <span className="block text-sm text-soft sm:hidden">{label}</span>
                <span className="hidden truncate text-sm text-soft sm:block">
                  Job {job.jobId}
                  {job.provider && `, ${agent ?? shortHex(job.provider)}`}
                </span>
              </span>
              <span className="hidden text-sm text-soft sm:block">{label}</span>
              {amount ? (
                <span
                  className={cx(
                    "text-end font-mono text-sm tabular-nums",
                    money === "locked" ? "font-medium text-brass" : "text-ink",
                  )}
                >
                  {formatUsdc(BigInt(amount))}
                </span>
              ) : (
                <span className="text-end text-sm text-faint">No price</span>
              )}
              <span className="hidden text-end text-sm text-faint sm:block">
                {now > 0 && `${formatDuration(now - job.createdAt)} ago`}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function ListPlaceholder({ rows }: { rows: number }) {
  return (
    <div role="status" aria-label="Loading jobs" className="space-y-2">
      {Array.from({ length: rows }, (_, row) => (
        <Placeholder key={row} className="h-18" />
      ))}
    </div>
  );
}
