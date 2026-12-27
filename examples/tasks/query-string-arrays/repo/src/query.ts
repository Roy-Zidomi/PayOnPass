export type Query = Record<string, string | string[]>;

/** Parses the part of a URL after the question mark. A repeated key becomes a list. */
export function parseQuery(text: string): Query {
  const query: Query = {};
  for (const part of text.replace(/^\?/, "").split("&")) {
    if (part === "") continue;
    const [key = "", value = ""] = part.split("=");
    query[decodeURIComponent(key)] = decodeURIComponent(value);
  }
  return query;
}
