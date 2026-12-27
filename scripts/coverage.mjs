// Measures contract coverage and fails below the targets of PRD 12: 95% of lines, 90% of branches.
import { foundry } from "./foundry.mjs";

const TARGETS = { lines: 95, branches: 90 };

const output = await foundry(
  "forge",
  [
    "coverage",
    "--no-match-contract",
    "InvariantsTest|GasTest",
    "--no-match-coverage",
    "(test|script|lib)/",
    "--report",
    "summary",
  ],
  { quiet: true },
);
const table = output.split("\n").filter((line) => line.startsWith("|"));
console.log(table.join("\n"));

const total = table.find((line) => line.startsWith("| Total"));
const [lines, , branches] = [...(total ?? "").matchAll(/([\d.]+)%/g)].map((match) =>
  Number(match[1]),
);
if (!(lines >= TARGETS.lines && branches >= TARGETS.branches)) {
  console.error(`Below the target of ${TARGETS.lines}% lines and ${TARGETS.branches}% branches`);
  process.exit(1);
}
