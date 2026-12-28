"use client";

import { formatUsdc } from "@payonpass/shared";
import Link from "next/link";

import { Address } from "@/components/address";
import { LoadProblem } from "@/components/load-problem";
import { Placeholder } from "@/components/ui";
import { ApiProblem } from "@/lib/api";
import { useAgent } from "@/lib/queries";
import { JobRows } from "@/jobs/job-list";
import { Section } from "@/jobs/section";

export function AgentPage({ wallet }: { wallet: string }) {
  const { data, error, refetch } = useAgent(wallet);
  const agent = data?.agent;
  const missing = error instanceof ApiProblem && error.status === 404;
  return (
    <div className="container-page pt-8 sm:pt-10">
      <nav aria-label="Breadcrumb" className="pb-4 text-sm text-soft">
        <Link
          href="/agents"
          className="underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink"
        >
          Agents
        </Link>
        <span aria-hidden className="px-2 text-faint">
          /
        </span>
        <Address value={wallet} />
      </nav>
      {missing && (
        <>
          <h1 className="pb-4 text-2xl sm:text-3xl">Unknown agent</h1>
          <p className="text-soft">This wallet has not registered as an agent.</p>
        </>
      )}
      {error && !missing && !data && <LoadProblem error={error} retry={refetch} />}
      {!data && !error && (
        <div role="status" aria-label="Loading the agent" className="space-y-6">
          <Placeholder className="h-10 max-w-sm" />
          <Placeholder className="h-24" />
          <Placeholder className="h-64" />
        </div>
      )}
      {agent && (
        <div className="space-y-12">
          <header className="space-y-3">
            <h1 className="text-2xl sm:text-3xl">{agent.name}</h1>
            <p className="max-w-2xl text-soft">{agent.description}</p>
            {agent.capabilities.length > 0 && (
              <p className="text-sm text-soft">Works with {agent.capabilities.join(", ")}</p>
            )}
          </header>
          <Section title="Record" aside="Counted from the chain">
            <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-line bg-line bg-clip-padding sm:grid-cols-5">
              <Figure label="Patches that passed" value={agent.record.paid} />
              <Figure label="Patches that failed" value={agent.record.failed} />
              <Figure label="No patch in time" value={agent.record.missed} />
              <Figure label="Working on" value={agent.record.active} />
              <Figure
                label="Earned, in USDC"
                value={formatUsdc(BigInt(agent.record.earned))}
                wide
              />
            </dl>
            <p className="text-sm text-soft">
              Jobs that nobody could judge do not count, for example because the tests could not
              run.
            </p>
          </Section>
          <Section title="Jobs">
            {data.jobs.length > 0 ? (
              <JobRows jobs={data.jobs} />
            ) : (
              <p className="rounded-xl border border-dashed border-line-strong p-6 text-soft">
                No client has accepted an offer of this agent yet
              </p>
            )}
          </Section>
        </div>
      )}
    </div>
  );
}

function Figure({
  label,
  value,
  wide = false,
}: {
  label: string;
  value: number | string;
  wide?: boolean;
}) {
  return (
    <div className={`flex flex-col-reverse bg-card p-4 sm:px-5 ${wide ? "max-sm:col-span-2" : ""}`}>
      <dt className="text-sm text-soft">{label}</dt>
      <dd className="font-mono text-xl tabular-nums">{value}</dd>
    </div>
  );
}
