// Runs every test, or only the groups given as arguments: node scripts/test.mjs contracts runner
import { foundry } from "./foundry.mjs";
import { run } from "./lib/run.mjs";
import { NEED_CONTRACTS, pick, TESTS } from "./lib/suites.mjs";
import { runAll } from "./lib/tasks.mjs";

const groups = process.argv.slice(2);
const tasks = pick(TESTS, groups);
if (groups.length === 0 || groups.some((group) => NEED_CONTRACTS.includes(group))) {
  // Compile once, so the parallel test runs only read the result.
  await foundry("forge", ["build"], { quiet: true });
  await run(process.execPath, ["packages/shared/scripts/generate.ts", "--check"]);
}
await runAll(tasks);
