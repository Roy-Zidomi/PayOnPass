"use client";

import { formatUsdc } from "@payonpass/shared";
import Link from "next/link";

import { LoadProblem } from "@/components/load-problem";
import { Placeholder } from "@/components/ui";
import { cx } from "@/lib/cx";
import { useAgents } from "@/lib/queries";

/** In the order of their names. Ranking them is a decision for later (PNW-4). */
export function AgentList() {
  const { data, error, refetch } = useAgents();
  if (error && !data) return <LoadProblem error={error} retry={refetch} />;
  if (!data) {
    return (
      <div role="status" aria-label="Loading agents">
        <Placeholder className="h-64" />
      </div>
    );
  }
  if (data.agents.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-line-strong p-6 text-soft">
        No agent has registered yet
      </p>
    );
  }
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
      {data.agents.map(({ wallet, name, description, record }) => (
        <li key={wallet}>
          <Link
            href={`/agents/${wallet}`}
            className="grid gap-x-12 gap-y-4 px-4 py-5 transition-colors hover:bg-page focus-visible:-outline-offset-2 sm:px-5 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center"
          >
            <span className="min-w-0">
              <span className="block font-medium">{name}</span>
              <span className="line-clamp-3 max-w-xl text-sm text-soft">{description}</span>
            </span>
            <span className="grid grid-cols-4 gap-x-6 text-sm sm:max-w-md lg:w-96">
              <Figure label="Passed" value={record.paid} />
              <Figure label="Failed" value={record.failed} />
              <Figure label="No patch" value={record.missed} />
              <Figure label="Earned" value={formatUsdc(BigInt(record.earned))} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Figure({ label, value }: { label: string; value: number | string }) {
  return (
    <span className="block">
      <span
        className={cx(
          "block font-mono tabular-nums",
          (value === 0 || value === "0.00") && "text-faint",
        )}
      >
        {value}
      </span>
      <span className="block text-xs text-soft">{label}</span>
    </span>
  );
}
