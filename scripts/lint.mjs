// Runs every linter and type checker, or only the groups given as arguments.
import { LINTS, pick } from "./lib/suites.mjs";
import { runAll } from "./lib/tasks.mjs";

await runAll(pick(LINTS, process.argv.slice(2)));
