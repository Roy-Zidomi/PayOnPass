export interface DiffLine {
  kind: "added" | "removed" | "same" | "place";
  text: string;
}

export interface DiffFile {
  path: string;
  added: number;
  removed: number;
  lines: DiffLine[];
}

/** Splits a Git patch into files. Only for showing it, the verifiers have a strict parser of their own. */
export function parseDiff(patch: string): DiffFile[] {
  const files: DiffFile[] = [];
  let inHunk = false;
  for (const text of patch.split("\n")) {
    if (text.startsWith("diff --git ")) {
      const path = / b\/(.+)$/.exec(text)?.[1] ?? text.slice(11);
      files.push({ path, added: 0, removed: 0, lines: [] });
      inHunk = false;
      continue;
    }
    const file = files.at(-1);
    if (!file) continue;
    if (text.startsWith("@@")) {
      inHunk = true;
      file.lines.push({ kind: "place", text });
    } else if (inHunk && text.startsWith("+")) {
      file.added += 1;
      file.lines.push({ kind: "added", text: text.slice(1) });
    } else if (inHunk && text.startsWith("-")) {
      file.removed += 1;
      file.lines.push({ kind: "removed", text: text.slice(1) });
    } else if (inHunk && text.startsWith(" ")) {
      file.lines.push({ kind: "same", text: text.slice(1) });
    }
  }
  return files;
}
