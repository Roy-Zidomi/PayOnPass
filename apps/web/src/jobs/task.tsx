"use client";

import { type JobDetail, RUNNER_IMAGES, specHashOf, type TaskSpec } from "@payonpass/shared";

import { Card, Notice, TextLink } from "@/components/ui";
import { formatDuration } from "@/lib/format";
import { sourceLink } from "@/lib/source";

import { Fact, Section } from "./section";

export function Task({ job }: { job: JobDetail }) {
  if (!job.spec) {
    return (
      <Section title="Task">
        <p className="text-soft">
          The description of this task was never given to this app. The contract only holds its
          hash.
        </p>
      </Section>
    );
  }
  return (
    <Section title="Task">
      <SpecView spec={job.spec} />
      <SpecHash spec={job.spec} onChain={job.specHash} />
    </Section>
  );
}

/** A task the way the agent and the verifiers get it. */
export function SpecView({ spec }: { spec: TaskSpec }) {
  const { repo, tests, constraints, environment } = spec;
  return (
    <div className="space-y-4">
      <p className="max-w-[42rem] whitespace-pre-line">{spec.description}</p>
      <Card className="px-5 py-2">
        <dl className="divide-y divide-line">
          <Fact label="Repository">
            <TextLink
              href={sourceLink(repo)}
              target="_blank"
              rel="noreferrer"
              className="break-all"
            >
              {repo.url.replace("https://github.com/", "")}
              {repo.subdir && `/${repo.subdir}`}
            </TextLink>
          </Fact>
          <Fact label="Commit">
            <span className="font-mono text-xs">{repo.baseCommit.slice(0, 12)}</span>
          </Fact>
          <Fact label="Has to pass">
            <Names names={tests.mustPass.map(patternText)} />
          </Fact>
          {tests.mustNotBreak.length > 0 && (
            <Fact label="Has to keep passing">
              <Names names={tests.mustNotBreak.map(patternText)} />
            </Fact>
          )}
          <Fact label="Test command">
            <span className="font-mono text-xs">{tests.command}</span>
          </Fact>
          <Fact label="Protected files">
            <Names names={constraints.protectedPaths} />
          </Fact>
          <Fact label="Changed lines">at most {constraints.maxChangedLines}</Fact>
          <Fact label="Time to work">{formatDuration(spec.workSeconds)}</Fact>
          <Fact label="Environment">
            Node {RUNNER_IMAGES[environment.image].tag}, {environment.cpu} CPU,{" "}
            {environment.memoryMb} MB, no network, {formatDuration(environment.timeoutSeconds)} per
            run
          </Fact>
        </dl>
      </Card>
    </div>
  );
}

/** A star stands for anything. Tests that are listed by name keep their role, so it covers the others. */
function patternText(pattern: string): string {
  if (pattern === "*") return "All other tests";
  const group = /^([^*]+) > \*$/.exec(pattern)?.[1];
  return group ? `All other tests in ${group}` : pattern;
}

function Names({ names }: { names: readonly string[] }) {
  return (
    <ul className="space-y-0.5">
      {names.map((name) => (
        <li key={name} className="break-words">
          {name}
        </li>
      ))}
    </ul>
  );
}

/** TGS-2: the hash on the screen is the one on the chain, and it is made from what the screen shows. */
export function SpecHash({ spec, onChain }: { spec: TaskSpec; onChain: string }) {
  const hash = specHashOf(spec);
  if (hash !== onChain) {
    return (
      <Notice tone="problem">
        This description does not match the hash in the contract. Do not trust it.
      </Notice>
    );
  }
  return (
    <p className="text-xs text-faint">
      The contract holds the hash of exactly this task:{" "}
      <span className="font-mono break-all">{hash}</span>
    </p>
  );
}
