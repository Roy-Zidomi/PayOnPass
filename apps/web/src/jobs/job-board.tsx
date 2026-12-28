"use client";

import type { JobStatus } from "@payonpass/shared";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useConnection } from "wagmi";

import { ConnectButton } from "@/components/connect";
import { cx } from "@/lib/cx";

import { JobList } from "./job-list";

const VIEWS = {
  all: { label: "All", status: [], empty: "Nobody has posted a task yet" },
  open: { label: "Open", status: ["open"], empty: "No task is waiting for an agent" },
  running: {
    label: "In progress",
    status: ["funded", "submitted"],
    empty: "No agent is working right now",
  },
  finished: {
    label: "Finished",
    status: ["completed", "rejected", "expired"],
    empty: "No job is finished yet",
  },
  mine: { label: "Mine", status: [], empty: "You have not posted a task with this wallet" },
} as const satisfies Record<string, { label: string; status: readonly JobStatus[]; empty: string }>;
type View = keyof typeof VIEWS;

/** The filter is part of the address, so it can be shared and survives going back. */
export function JobBoard() {
  const chosen = useSearchParams().get("show") ?? "all";
  const view: View = chosen in VIEWS ? (chosen as View) : "all";
  const { address } = useConnection();
  const { status, empty } = VIEWS[view];
  return (
    <div className="space-y-6">
      <nav
        aria-label="Filter jobs"
        className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 sm:mx-0 sm:px-0"
      >
        {(Object.keys(VIEWS) as View[]).map((id) => (
          <Link
            key={id}
            href={id === "all" ? "/jobs" : `/jobs?show=${id}`}
            replace
            scroll={false}
            aria-current={id === view ? "true" : undefined}
            className={cx(
              "flex h-9 shrink-0 items-center rounded-lg px-3 text-sm transition-colors focus-visible:-outline-offset-2",
              id === view ? "bg-well font-medium text-ink" : "text-soft hover:text-ink",
            )}
          >
            {VIEWS[id].label}
          </Link>
        ))}
      </nav>
      {view === "mine" && !address ? (
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-line bg-card p-6">
          <p className="text-soft">Connect the wallet that you post tasks with</p>
          <ConnectButton look="secondary" />
        </div>
      ) : (
        <JobList
          filter={view === "mine" ? { client: address?.toLowerCase() } : { status }}
          empty={empty}
        />
      )}
    </div>
  );
}
