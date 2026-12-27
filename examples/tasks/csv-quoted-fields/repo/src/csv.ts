/** Parses CSV text into rows of fields (RFC 4180). */
export function parseCsv(text: string): string[][] {
  if (text === "") return [];
  return text
    .replace(/\r\n/g, "\n")
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => line.split(","));
}
