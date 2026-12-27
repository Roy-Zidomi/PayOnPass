import type { z } from "zod";

/** An answer other than success that the caller can act on. Anything else becomes a plain 500. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly issues: { path: string; message: string }[] | undefined;

  constructor(
    status: number,
    code: string,
    message: string,
    issues?: { path: string; message: string }[],
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

export const notFound = (what: string) =>
  new HttpError(404, "not_found", `There is no such ${what}`);

/** Checks untrusted input. The answer names every field that is wrong. */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new HttpError(
    400,
    "invalid_request",
    "Some fields are not valid",
    result.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
  );
}
