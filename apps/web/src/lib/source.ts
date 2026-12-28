export interface Source {
  url: string;
  baseCommit: string;
  subdir: string;
}

export type SourceProblem = "not_github" | "no_commit";

const LINK =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/(?:tree|commit|blob)\/([^/]+)(?:\/(.*))?)?\/?$/;

/**
 * Reads a link to a commit or to a folder at a commit. A link with a branch name is refused, because a branch
 * moves and the task would then describe other files than the client looked at.
 */
export function parseSource(link: string): Source | SourceProblem {
  const [address = ""] = link.trim().split(/[?#]/);
  const match = LINK.exec(address);
  if (!match) return "not_github";
  const [, owner = "", name = "", ref = "", folder = ""] = match;
  if (!/^[0-9a-f]{40}$/.test(ref)) return "no_commit";
  return {
    url: `https://github.com/${owner}/${name}`,
    baseCommit: ref,
    subdir: decodeURIComponent(folder).replace(/\/+$/, ""),
  };
}

export function sourceLink({ url, baseCommit, subdir }: Source): string {
  const folder = subdir.split("/").map(encodeURIComponent).join("/");
  return `${url}/tree/${baseCommit}${folder ? `/${folder}` : ""}`;
}
