// Plays the whole market in a browser: make e2e
//
// Needs Docker. Builds the web app for production and uses its own ports, so `make dev` can keep running.
import { resolve } from "node:path";

import { foundry } from "./foundry.mjs";
import { root, run } from "./lib/run.mjs";
import { webEnvironment } from "./lib/stack.mjs";

const node = process.execPath;
/** Also in e2e/market.spec.ts. */
const FIRST_PORT = 4410;

const e2e = resolve(root, "e2e");
const web = resolve(root, "apps/web");
const playwright = resolve(e2e, "node_modules/@playwright/test/cli.js");

console.log("Compiling the contracts, building the web app and looking for a browser");
await Promise.all([
  foundry("forge", ["build"], { quiet: true }),
  run(node, ["node_modules/next/dist/bin/next", "build"], {
    cwd: web,
    env: { ...process.env, ...webEnvironment(FIRST_PORT) },
    quiet: true,
  }),
  run(node, [playwright, "install", "--only-shell", "chromium"], { quiet: true }),
]).catch((error) => {
  console.error(error.message);
  process.exit(1);
});
await run(node, [playwright, "test", ...process.argv.slice(2)], { cwd: e2e }).catch(() =>
  process.exit(1),
);
