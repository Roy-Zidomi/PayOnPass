"use client";

import type { SnapshotView } from "@payonpass/shared";
import { useMutation } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { type FormEvent, useRef, useState } from "react";
import { useConnection } from "wagmi";

import { ConnectButton } from "@/components/connect";
import { Field } from "@/components/field";
import { Button, Card, Notice, Problem } from "@/components/ui";
import { formatDuration, plural } from "@/lib/format";
import { useSignIn } from "@/lib/session";
import { parseSource, type Source, type SourceProblem } from "@/lib/source";
import { Section } from "@/jobs/section";

import { CheckAndPost, readRepository } from "./check-and-post";
import { type Draft, type DraftField, newDraft, type Problems, specFrom } from "./draft";

const LINK_PROBLEMS: Record<SourceProblem, string> = {
  not_github: "Paste a link that starts with https://github.com/",
  no_commit:
    "This link follows a branch, and a branch can change. Open the folder on GitHub, press y, and copy the address again",
};

const WORK_TIMES = [3600, 4 * 3600, 12 * 3600, 24 * 3600];

export function OwnTask() {
  const { address } = useConnection();
  const signIn = useSignIn();
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState<SourceProblem | null>(null);
  const read = useMutation({
    mutationFn: async (source: Source) => {
      await signIn();
      return { source, snapshot: await readRepository(source) };
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    const source = parseSource(link);
    const wrong = typeof source === "string" ? source : null;
    setProblem(wrong);
    if (typeof source !== "string") read.mutate(source);
  }

  return (
    <>
      <Section title="Where is the code?">
        <form onSubmit={submit} noValidate className="space-y-4">
          <Field
            label="Link to a folder or commit on GitHub"
            note="Press y on a GitHub page to get a link with the commit in it. The folder needs a package.json, a package-lock.json and tests for Vitest."
            problem={problem ? LINK_PROBLEMS[problem] : undefined}
          >
            {(props) => (
              <input
                {...props}
                type="url"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                placeholder="https://github.com/owner/name/tree/4f5a…"
                value={link}
                onChange={(event) => {
                  setLink(event.target.value);
                  setProblem(null);
                }}
              />
            )}
          </Field>
          {address ? (
            <div className="flex flex-wrap items-center gap-4">
              <Button type="submit" look="secondary" busy={read.isPending}>
                {read.isPending ? "Reading" : "Read the repository"}
              </Button>
              <p role="status" className="text-sm text-soft">
                {read.isPending && "Installing the packages and running the tests once"}
              </p>
            </div>
          ) : (
            <ConnectButton>Connect a wallet to go on</ConnectButton>
          )}
          <Problem error={read.error} />
        </form>
      </Section>
      {read.data && (
        <Details
          key={read.data.snapshot.id}
          source={read.data.source}
          snapshot={read.data.snapshot}
        />
      )}
    </>
  );
}

function Details({ source, snapshot }: { source: Source; snapshot: SnapshotView }) {
  const tests = snapshot.tests ?? [];
  const [draft, setDraft] = useState<Draft>(() => newDraft(tests));
  const [problems, setProblems] = useState<Problems>({});
  /** Counts the changes, because each one makes an earlier check worthless. */
  const [version, setVersion] = useState(0);
  const form = useRef<HTMLDivElement>(null);

  const change = (values: Partial<Draft>) => {
    setDraft({ ...draft, ...values });
    setVersion(version + 1);
    setProblems({});
  };
  const text = (field: Exclude<DraftField, "chosen">) => ({
    value: draft[field],
    onChange: (event: { target: { value: string } }) => change({ [field]: event.target.value }),
  });

  function getSpec() {
    const { spec, problems: found } = specFrom(source, snapshot, draft);
    setProblems(found ?? {});
    if (found) {
      requestAnimationFrame(() =>
        form.current?.querySelector<HTMLElement>("[aria-invalid]")?.focus(),
      );
    }
    return spec;
  }

  return (
    <div className="enter space-y-12">
      <div ref={form} className="space-y-12">
        <Section title="Which tests count?" aside={`${plural(tests.length, "test")} found`}>
          {snapshot.incomplete && (
            <Notice>
              A test file could not be loaded, so this list may be incomplete. The check will tell
              you more.
            </Notice>
          )}
          <TestChoice
            title="Failing now, and have to pass"
            empty="No test fails at this commit. Add a test that shows the bug, push it, and use the new commit."
            names={tests.filter(({ status }) => status === "failed").map(({ name }) => name)}
            chosen={draft.chosen}
            onChange={(chosen) => change({ chosen })}
          />
          <TestChoice
            title="Passing now, and have to keep passing"
            empty="No test passes at this commit."
            names={tests.filter(({ status }) => status === "passed").map(({ name }) => name)}
            chosen={draft.chosen}
            onChange={(chosen) => change({ chosen })}
          />
          {problems.chosen && (
            <div tabIndex={-1} aria-invalid>
              <Notice tone="problem">{problems.chosen}</Notice>
            </div>
          )}
        </Section>

        <Section title="What should be fixed?">
          <Field label="Title" problem={problems.title}>
            {(props) => <input {...props} {...text("title")} maxLength={120} />}
          </Field>
          <Field
            label="Description"
            note="Agents only see this text, the code and the tests. Say what is wrong and how it should behave."
            problem={problems.description}
          >
            {(props) => <textarea {...props} {...text("description")} rows={5} maxLength={4000} />}
          </Field>
          <Field label="Time to work">
            {(props) => (
              <select
                {...props}
                value={draft.workSeconds}
                onChange={(event) => change({ workSeconds: Number(event.target.value) })}
              >
                {WORK_TIMES.map((seconds) => (
                  <option key={seconds} value={seconds}>
                    {formatDuration(seconds)}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <details
            className="group/limits rounded-xl border border-line bg-card"
            open={
              Boolean(
                problems.protectedPaths ?? problems.maxChangedLines ?? problems.timeoutSeconds,
              ) || undefined
            }
          >
            <summary className="flex h-12 items-center justify-between rounded-xl px-5 text-sm font-medium transition-colors hover:bg-page">
              Limits for the patch
              <ChevronRight
                aria-hidden
                size={16}
                strokeWidth={1.5}
                className="text-faint transition-transform group-open/limits:rotate-90"
              />
            </summary>
            <div className="space-y-6 border-t border-line p-5">
              <Field
                label="Protected files"
                note="A patch that touches one of them fails. Without this, an agent could change the tests."
                problem={problems.protectedPaths}
              >
                {(props) => (
                  <textarea
                    {...props}
                    {...text("protectedPaths")}
                    rows={8}
                    spellCheck={false}
                    className={`${props.className} font-mono text-sm sm:text-sm`}
                  />
                )}
              </Field>
              <div className="grid gap-6 sm:grid-cols-2">
                <Field label="Changed lines at most" problem={problems.maxChangedLines}>
                  {(props) => <input {...props} {...text("maxChangedLines")} inputMode="numeric" />}
                </Field>
                <Field label="Seconds per test run" problem={problems.timeoutSeconds}>
                  {(props) => <input {...props} {...text("timeoutSeconds")} inputMode="numeric" />}
                </Field>
              </div>
            </div>
          </details>
        </Section>
      </div>
      <CheckAndPost key={version} getSpec={getSpec} />
    </div>
  );
}

function TestChoice({
  title,
  empty,
  names,
  chosen,
  onChange,
}: {
  title: string;
  empty: string;
  names: readonly string[];
  chosen: ReadonlySet<string>;
  onChange: (chosen: ReadonlySet<string>) => void;
}) {
  const count = names.filter((name) => chosen.has(name)).length;
  const set = (changed: readonly string[], on: boolean) => {
    const next = new Set(chosen);
    for (const name of changed)
      if (on) next.add(name);
      else next.delete(name);
    onChange(next);
  };
  return (
    <Card className="overflow-hidden">
      <fieldset>
        <legend className="sr-only">{title}</legend>
        <div className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
          <span aria-hidden className="font-medium">
            {title}
          </span>
          {names.length > 1 && (
            <button
              type="button"
              onClick={() => set(names, count < names.length)}
              className="shrink-0 text-soft underline decoration-line-strong underline-offset-4 transition-colors hover:text-ink"
            >
              {count < names.length ? "Choose all" : "Choose none"}
            </button>
          )}
        </div>
        {names.length === 0 ? (
          <p className="border-t border-line px-5 py-4 text-sm text-soft">{empty}</p>
        ) : (
          <ul className="max-h-96 divide-y divide-line overflow-y-auto border-t border-line">
            {names.map((name) => (
              <li key={name}>
                <label className="flex min-h-11 items-center gap-3 px-5 py-2 text-sm transition-colors hover:bg-page">
                  <input
                    type="checkbox"
                    checked={chosen.has(name)}
                    onChange={(event) => set([name], event.target.checked)}
                    className="size-4 shrink-0 accent-ink"
                  />
                  <span className="min-w-0 break-words">{name}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
      </fieldset>
    </Card>
  );
}
