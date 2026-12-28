"use client";

import { isTerminal, type JobDetail } from "@payonpass/shared";
import Link from "next/link";
import type { ReactNode } from "react";
import { useConnection } from "wagmi";

import { LoadProblem } from "@/components/load-problem";
import { Punch } from "@/components/punch";
import { Moment } from "@/components/time";
import { Notice, Placeholder } from "@/components/ui";
import { ApiProblem } from "@/lib/api";
import { cx } from "@/lib/cx";
import { describeJob, stagesOf } from "@/lib/job";
import { useJob } from "@/lib/queries";

import { History } from "./history";
import { MoneyPanel } from "./money-panel";
import { Offers } from "./offers";
import { Patch } from "./patch";
import { ChainOnlyPanel } from "./rescue";
import { Task } from "./task";
import { Verdict } from "./verdict";
import { Work } from "./work";

export function JobPage({ jobId }: { jobId: string }) {
  const { data: job, error, refetch } = useJob(jobId);
  const { address } = useConnection();

  if (!job) {
    return (
      <Frame jobId={jobId} title={error ? `Job ${jobId}` : null}>
        {!error && <LoadingJob />}
        {error && isMissing(error) && (
          <p className="text-soft">
            There is no job with this number. If it was posted a moment ago, it shows up here as
            soon as the app has read its block.
          </p>
        )}
        {error && !isMissing(error) && (
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <LoadProblem error={error} retry={refetch} />
            <ChainOnlyPanel jobId={jobId} />
          </div>
        )}
      </Frame>
    );
  }

  const isClient = address?.toLowerCase() === job.client;
  const open = job.status === "open";
  /** The page was loaded before our servers went down, so what it shows may be old by now. */
  const outdated = error !== null;
  return (
    <Frame jobId={jobId} title={job.title ?? "Untitled task"} job={job}>
      {outdated && (
        <Notice className="mb-8">
          The servers of this app do not answer, so this page may be out of date. What the contract
          says is read from the chain itself.
        </Notice>
      )}
      <Stages job={job} />
      <div
        className={cx(
          "grid gap-12 pt-10 lg:grid-cols-[minmax(0,1fr)_21rem]",
          open && "lg:grid-rows-[auto_1fr]",
        )}
      >
        {/* On a phone the offers come before the money, because the client has to act on them. */}
        {open && (
          <div className="min-w-0">
            <Offers job={job} isClient={isClient} />
          </div>
        )}
        <aside className={cx("lg:col-start-2 lg:row-start-1", open && "lg:row-span-2")}>
          <div className="space-y-4 lg:sticky lg:top-6">
            {outdated ? (
              <ChainOnlyPanel jobId={jobId} />
            ) : (
              <MoneyPanel job={job} isClient={isClient} />
            )}
          </div>
        </aside>
        <div className={cx("min-w-0 space-y-12 lg:col-start-1", !open && "lg:row-start-1")}>
          {job.court !== "none" && <Verdict job={job} />}
          {job.funded && job.provider && <Work job={job} />}
          {job.deliverable && <Patch job={job} hash={job.deliverable} />}
          <Task job={job} />
          <History history={job.history} />
        </div>
      </div>
    </Frame>
  );
}

const isMissing = (error: Error) => error instanceof ApiProblem && error.status === 404;

function Frame({
  jobId,
  title,
  job,
  children,
}: {
  jobId: string;
  title: string | null;
  job?: JobDetail;
  children: ReactNode;
}) {
  return (
    <div className="container-page pt-8 sm:pt-10">
      <nav aria-label="Breadcrumb" className="pb-4 text-sm text-soft">
        <Link
          href="/jobs"
          className="underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink"
        >
          Jobs
        </Link>
        <span aria-hidden className="px-2 text-faint">
          /
        </span>
        Job {jobId}
      </nav>
      <header className="space-y-4 pb-8">
        {title ? (
          <h1 className="max-w-3xl text-2xl sm:text-3xl">{title}</h1>
        ) : (
          <Placeholder className="h-10 max-w-xl" />
        )}
        {job && <Status job={job} />}
      </header>
      {children}
    </div>
  );
}

/** OPS-1: what is only provisional has to look different from what is final. */
function Status({ job }: { job: JobDetail }) {
  const { label, punch } = describeJob(job);
  const final = job.finality === "finalized";
  const over = isTerminal(job.status);
  // "Open for offers, final" would only confuse people.
  const chip = !final ? "Provisional" : over ? "Final" : null;
  return (
    <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="flex items-center gap-2.5 font-medium">
        <Punch face={punch} size={24} />
        {label}
      </span>
      {chip && (
        <span
          className={cx(
            "rounded-sm border px-2 py-0.5 text-sm",
            final ? "border-ink bg-ink text-white" : "border-dashed border-faint text-soft",
          )}
        >
          {chip}
        </span>
      )}
      {over && (
        <span className="text-sm text-soft">
          {final ? "This cannot change anymore" : "The block that says so can still be replaced"}
        </span>
      )}
    </p>
  );
}

function Stages({ job }: { job: JobDetail }) {
  const stages = stagesOf(job);
  return (
    <ol className="flex gap-1.5">
      {stages.map(({ label, time }) => (
        <li
          key={label}
          className={cx(
            "min-w-0 flex-1 border-t-2 pt-2 text-xs sm:text-sm",
            time === null ? "border-line text-faint" : "border-ink",
          )}
        >
          {label}
          {time === null ? (
            <span className="sr-only"> (not yet)</span>
          ) : (
            <span className="hidden text-xs text-faint sm:block">
              <Moment at={time} />
            </span>
          )}
        </li>
      ))}
    </ol>
  );
}

function LoadingJob() {
  return (
    <div
      role="status"
      aria-label="Loading the job"
      className="grid gap-12 lg:grid-cols-[1fr_21rem]"
    >
      <div className="space-y-4">
        <Placeholder className="h-32" />
        <Placeholder className="h-64" />
      </div>
      <Placeholder className="h-80" />
    </div>
  );
}
