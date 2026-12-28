"use client";

import type { Hex32, JobDetail } from "@payonpass/shared";
import { Download } from "lucide-react";

import { CopyLine } from "@/components/copy";
import { Button, Placeholder, Problem } from "@/components/ui";
import { cx } from "@/lib/cx";
import { type DiffFile, type DiffLine, parseDiff } from "@/lib/diff";
import { usePatch } from "@/lib/queries";

import { Section } from "./section";

/** More than this and the browser gets slow. The download has all of it. */
const MAX_LINES = 1500;

const LINE: Record<DiffLine["kind"], { row: string; sign: string; name: string }> = {
  added: { row: "bg-pass-wash", sign: "+", name: "added" },
  removed: { row: "bg-fail-wash", sign: "\u2212", name: "removed" },
  same: { row: "", sign: "", name: "" },
  place: { row: "text-faint", sign: "", name: "" },
};

/** The thing the client pays for. */
export function Patch({ job, hash }: { job: JobDetail; hash: Hex32 }) {
  const { data: patch, error } = usePatch(hash);
  const fileName = `payonpass-job-${job.jobId}.patch`;

  function download() {
    const url = URL.createObjectURL(new Blob([patch!.bytes]));
    const link = Object.assign(document.createElement("a"), { href: url, download: fileName });
    link.click();
    URL.revokeObjectURL(url);
  }

  if (error) {
    return (
      <Section title="Patch">
        <Problem error={error} />
      </Section>
    );
  }
  if (!patch) {
    return (
      <Section title="Patch">
        <Placeholder className="h-48" />
      </Section>
    );
  }
  const files = parseDiff(patch.text);
  const folder = job.spec?.repo.subdir;
  return (
    <Section
      title="Patch"
      aside={
        <Button look="secondary" size="sm" onClick={download}>
          <Download aria-hidden size={16} strokeWidth={1.5} />
          Download
        </Button>
      }
    >
      {files.map((file) => (
        <File key={file.path} file={file} />
      ))}
      {files.length === 0 && <p className="text-soft">This file is not a Git patch.</p>}
      <div className="space-y-2">
        <p className="text-sm text-soft">
          Read it before you merge it. In the root of your repository, this command applies it:
        </p>
        <CopyLine
          label="Copy the command"
          text={`git apply ${folder ? `--directory=${folder} ` : ""}${fileName}`}
        />
        <p className="text-xs text-faint">
          The SHA-256 of this file is the one in the contract, checked in your browser.
        </p>
      </div>
    </Section>
  );
}

function File({ file }: { file: DiffFile }) {
  const shown = file.lines.slice(0, MAX_LINES);
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-card">
      <p className="flex justify-between gap-4 border-b border-line px-4 py-3 text-sm">
        <span className="truncate font-mono text-xs leading-5">{file.path}</span>
        <span className="shrink-0 font-mono text-xs leading-5 tabular-nums">
          <span className="text-pass">+{file.added}</span>{" "}
          <span className="text-fail">{`\u2212${file.removed}`}</span>
        </span>
      </p>
      <div
        tabIndex={0}
        role="group"
        aria-label={`Changes in ${file.path}`}
        className="overflow-x-auto py-2"
      >
        <pre className="w-max min-w-full font-mono text-xs leading-5">
          {shown.map(({ kind, text }, index) => {
            const { row, sign, name } = LINE[kind];
            return (
              <span key={index} className={cx("flex px-4", row)}>
                <span aria-hidden className="w-5 shrink-0 text-faint select-none">
                  {sign}
                </span>
                {name && <span className="sr-only">{name}: </span>}
                {text || " "}
              </span>
            );
          })}
        </pre>
      </div>
      {file.lines.length > shown.length && (
        <p className="border-t border-line px-4 py-3 text-sm text-soft">
          {file.lines.length - shown.length} more lines are in the download.
        </p>
      )}
    </div>
  );
}
