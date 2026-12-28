"use client";

import type { Hex32, JobDetail, Trace } from "@payonpass/shared";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";

import { Button, Notice, Placeholder, Problem, Spinner } from "@/components/ui";
import { formatDollars, formatDuration, plural, shortHex } from "@/lib/format";
import { STOP_REASON_TEXT } from "@/lib/job";
import { useAgents, useTrace } from "@/lib/queries";

import { Section } from "./section";

/** What the agent did (AGN-3, AGN-5). Everything in here is reported by the agent itself. */
export function Work({ job }: { job: JobDetail }) {
  const agents = useAgents().data?.agents;
  const [open, setOpen] = useState(false);
  const { run, provider } = job;
  const agent = provider && (
    <Link
      href={`/agents/${provider}`}
      className="underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink"
    >
      {agents?.find(({ wallet }) => wallet === provider)?.name ?? shortHex(provider)}
    </Link>
  );
  if (!run) {
    return (
      <Section title="Work">
        <p className="text-soft">There is no report from {agent} about its work.</p>
      </Section>
    );
  }
  return (
    <Section title="Work">
      <p className="flex flex-wrap items-center gap-x-2">
        {run.status === "working" && <Spinner />}
        <span>
          {agent} {run.status === "working" ? "is working" : "stopped"} after{" "}
          {plural(run.steps, "step")} and {formatDollars(run.costUsd)} for the language model.
        </span>
        {run.stopReason && <span className="text-soft">{STOP_REASON_TEXT[run.stopReason]}.</span>}
      </p>
      {run.scripted ? (
        <Notice>
          This run was scripted. It played back the known solution of a sample task, and no language
          model was used.
        </Notice>
      ) : (
        <p className="text-sm text-soft">Model: {run.model}</p>
      )}
      {run.trace && !open && (
        <Button look="secondary" size="sm" onClick={() => setOpen(true)}>
          Show every step
        </Button>
      )}
      {run.trace && open && <Steps hash={run.trace} />}
    </Section>
  );
}

function Steps({ hash }: { hash: Hex32 }) {
  const { data: trace, error } = useTrace(hash);
  if (error) return <Problem error={error} />;
  if (!trace) return <Placeholder className="h-48" />;
  return (
    <ol className="enter divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
      {trace.steps.map((step, index) => (
        <li key={index}>
          <details className="group/step">
            <summary className="grid grid-cols-[1.5rem_1fr_auto_1rem] items-center gap-3 px-4 py-3 text-sm transition-colors hover:bg-page focus-visible:-outline-offset-2 sm:px-5">
              <span className="font-mono text-xs text-faint">{index + 1}</span>
              <span className="truncate">{stepText(step)}</span>
              <span className="text-faint tabular-nums">
                {formatDuration(step.durationMs / 1000)}
              </span>
              <ChevronRight
                aria-hidden
                size={16}
                strokeWidth={1.5}
                className="text-faint transition-transform group-open/step:rotate-90"
              />
            </summary>
            <div className="space-y-3 border-t border-line bg-page px-4 py-4 sm:px-5">
              {Object.entries(step.input).map(([name, value]) => (
                <Text key={name} label={name.replaceAll("_", " ")} text={value} />
              ))}
              <Text label="answer" text={step.output || "(nothing)"} />
              <p className="text-xs text-faint">Cost {formatDollars(step.costUsd)}</p>
            </div>
          </details>
        </li>
      ))}
    </ol>
  );
}

function Text({ label, text }: { label: string; text: string }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-soft">{label}</p>
      <pre
        tabIndex={0}
        className="max-h-80 overflow-auto rounded-lg border border-line bg-card p-3 font-mono text-xs whitespace-pre-wrap"
      >
        {text}
      </pre>
    </div>
  );
}

function stepText({ tool, input }: Trace["steps"][number]): string {
  switch (tool) {
    case "list_files":
      return input.folder ? `Listed the files in ${input.folder}` : "Listed the files";
    case "read_file":
      return `Read ${input.path}`;
    case "search":
      return `Searched for ${input.text}`;
    case "edit_file":
      return `Edited ${input.path}`;
    case "write_file":
      return `Wrote ${input.path}`;
    case "delete_file":
      return `Deleted ${input.path}`;
    case "run_command":
      return `Ran ${input.command}`;
    case "run_tests":
      return "Ran the tests";
    case "finish":
      return "Handed in the work";
    case "give_up":
      return "Gave up";
    case null:
      return "Answered without doing anything";
    default:
      return tool;
  }
}
