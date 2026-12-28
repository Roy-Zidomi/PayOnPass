"use client";

import type { EvidenceView, JobDetail, ReasonCode, VoteView } from "@payonpass/shared";

import { Address } from "@/components/address";
import { Punch } from "@/components/punch";
import { TestTable } from "@/components/test-table";
import { Placeholder } from "@/components/ui";
import { plural, shortHex } from "@/lib/format";
import { punchesOf } from "@/lib/money";
import { useEvidence, useMarket } from "@/lib/queries";

import { Section } from "./section";

const REASONS: Record<ReasonCode, string> = {
  patch_unavailable: "The patch could not be downloaded",
  patch_malformed: "The patch is not a valid Git patch",
  patch_does_not_apply: "The patch does not fit the files of the task",
  protected_path_touched: "The patch changes a protected file",
  too_many_changed_lines: "The patch changes more lines than the task allows",
  tests_failed: "At least one test failed",
  tests_inconsistent: "A test gave different results in different runs",
  run_timed_out: "A run took longer than the task allows",
  no_test_report: "The tests ended without a report",
  test_file_not_loaded: "A test file could not be loaded",
  image_unavailable: "The test environment could not be started",
  dependencies_unavailable: "The packages of the project could not be installed",
  snapshot_unavailable: "The files of the task could not be downloaded",
};

/** The votes and what the verifiers saw. */
export function Verdict({ job }: { job: JobDetail }) {
  const market = useMarket();
  const opened = job.votes.some((vote) => vote.verdict);
  const { data } = useEvidence(job.jobId, opened);
  if (!market) return <Placeholder className="h-48" />;

  const punches = punchesOf(job, market.panel);
  const seats = market.panel.length;
  return (
    <Section
      title="Verdict"
      aside={
        seats === 1
          ? "Decided by one verifier"
          : `Decided when ${market.quorum} of ${seats} verifiers agree`
      }
    >
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {market.panel.map((verifier, seat) => {
          const vote = job.votes.find((candidate) => candidate.verifier === verifier);
          return (
            <li
              key={verifier}
              className="flex items-center gap-3.5 rounded-xl border border-line bg-card p-4"
            >
              <Punch face={punches[seat]!} size={40} />
              <div className="min-w-0 text-sm">
                <p className="font-medium">{voteText(vote, job)}</p>
                <p className="text-soft">
                  <Address value={verifier} />
                </p>
              </div>
            </li>
          );
        })}
      </ul>
      {!opened && (
        <p className="text-sm text-soft">
          Each verifier runs the tests three times on its own and locks its vote. Nobody can read a
          vote before all of them are locked, so nobody can copy one.
        </p>
      )}
      {opened &&
        groupByResult(data?.evidence ?? []).map((views) => (
          <Seen key={views[0].resultHash} views={views} />
        ))}
    </Section>
  );
}

function voteText(vote: VoteView | undefined, job: JobDetail): string {
  const over = job.court === "finalized" || job.status === "expired";
  if (!vote) return over ? "Did not vote" : "Runs the tests";
  if (!vote.verdict) return over ? "Never opened its vote" : "Vote locked";
  return { pass: "Voted pass", fail: "Voted fail", invalid: "Could not run the tests" }[
    vote.verdict
  ];
}

type Group = [EvidenceView, ...EvidenceView[]];

/** Honest verifiers see the same thing and publish the same bytes, so there is one table for all of them. */
function groupByResult(views: readonly EvidenceView[]): Group[] {
  const groups = new Map<string, Group>();
  for (const view of views) {
    const group = groups.get(view.resultHash);
    if (group) group.push(view);
    else groups.set(view.resultHash, [view]);
  }
  return [...groups.values()];
}

function Seen({ views }: { views: Group }) {
  const { evidence, resultHash } = views.find((view) => view.evidence) ?? views[0];
  if (!evidence) {
    return <p className="text-sm text-soft">The evidence of this vote is not published yet.</p>;
  }
  return (
    <div className="space-y-3">
      {evidence.reasons.length > 0 && (
        <ul className="space-y-1">
          {evidence.reasons.map((reason) => (
            <li key={reason}>{REASONS[reason]}</li>
          ))}
        </ul>
      )}
      {evidence.tests.length > 0 && (
        <TestTable tests={evidence.tests} caption="Result of each test in each run" />
      )}
      <p className="text-sm text-soft">
        {evidence.patch &&
          `The patch changes ${plural(evidence.patch.changedLines, "line")} in ${plural(evidence.patch.files.length, "file")}. `}
        {views.length > 1 && `${views.length} verifiers saw exactly this. `}
        Evidence <span className="font-mono text-xs">{shortHex(resultHash)}</span>
      </p>
    </div>
  );
}
