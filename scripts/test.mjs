// Runs every test, or only the groups given as arguments: node scripts/test.mjs contracts runner
import { foundry } from "./foundry.mjs";
import { run } from "./lib/run.mjs";
import { pick, TESTS } from "./lib/suites.mjs";
import { runAll } from "./lib/tasks.mjs";

const tasks = pick(TESTS, process.argv.slice(2));
if (tasks.some((task) => task.args.includes("forge"))) {
  // Compile once, so the parallel test runs only read the result.
  await foundry("forge", ["build"], { quiet: true });
  await run(process.execPath, ["packages/shared/scripts/generate.ts", "--check"]);
}
await runAll(tasks);
