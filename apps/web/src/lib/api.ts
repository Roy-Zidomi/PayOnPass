import type { ApiError } from "@payonpass/shared";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4311";

/** The API answered with a refusal. Its message is written for people. */
export class ApiProblem extends Error {
  readonly status: number;
  readonly code: string;
  readonly issues: readonly { path: string; message: string }[];

  constructor(status: number, { code, message, issues = [] }: ApiError["error"]) {
    super(message);
    this.name = "ApiProblem";
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

/** There was no answer at all. */
export class ApiUnreachable extends Error {
  constructor(cause: unknown) {
    super("The servers of this app do not answer", { cause });
    this.name = "ApiUnreachable";
  }
}

export async function api<T>(
  path: string,
  { method = "GET", body }: { method?: "GET" | "POST" | "PUT"; body?: unknown } = {},
): Promise<T> {
  let answer: Response;
  try {
    answer = await fetch(API_URL + path, {
      method,
      credentials: "include",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? null : JSON.stringify(body),
    });
  } catch (error) {
    throw new ApiUnreachable(error);
  }
  if (answer.ok) return (await answer.json()) as T;
  const problem = (await answer.json().catch(() => null)) as ApiError | null;
  throw new ApiProblem(
    answer.status,
    problem?.error ?? { code: "unknown", message: `The API answered with ${answer.status}` },
  );
}

/** A file that an agent or a verifier published. Its name is its SHA-256. */
export function artifactUrl(hash: string): string {
  return `${API_URL}/v1/artifacts/${hash}`;
}
