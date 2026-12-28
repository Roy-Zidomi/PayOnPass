// Runs the whole market on this machine: make dev
//
// It starts with an empty chain every time and removes everything when you press Ctrl+C.
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseEnv } from "node:util";

import { foundry } from "./foundry.mjs";
import { root } from "./lib/run.mjs";
import { startStack, waitForUrl } from "./lib/stack.mjs";

const FIRST_PORT = 4310;

function readSettings() {
  const file = resolve(root, ".env");
  const settings = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  return {
    groqKey: settings.GROQ_API_KEY || undefined,
    model: settings.PAYONPASS_LLM_MODEL || undefined,
    jobLimit: settings.PAYONPASS_LLM_JOB_LIMIT_USD || undefined,
    dayLimit: settings.PAYONPASS_LLM_DAY_LIMIT_USD || undefined,
  };
}

/** Services write JSON lines. Shown short, with everything that needs attention. */
function show(name, line) {
  let text = line;
  try {
    const { level, msg, err } = JSON.parse(line);
    const problem = ["warn", "warning", "error", "fatal"].includes(level) || Number(level) >= 40;
    text = `${problem ? "! " : ""}${msg}${err ? ` ${typeof err === "string" ? err : err.message}` : ""}`;
  } catch {
    // Not JSON, for example output of Next.js.
  }
  console.log(`${name.padEnd(14)} ${text}`);
}

async function main() {
  console.log("Compiling the contracts");
  await foundry("forge", ["build"], { quiet: true });
  console.log("Starting a chain, a database and storage");
  const stack = await startStack({
    name: "dev",
    firstPort: FIRST_PORT,
    web: "dev",
    llm: readSettings(),
    onOutput: show,
    onExit: (name, code) => console.log(`${name.padEnd(14)} ! stopped with code ${code}`),
  });
  const stop = () => {
    console.log("\nStopping");
    void stack.stop().then(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await waitForUrl(`${stack.apiUrl}/v1/health`);
  await waitForUrl(stack.webUrl, 180);
  console.log(`\nThe market is open: ${stack.webUrl}`);
  console.log(
    stack.scripted
      ? "No GROQ_API_KEY in .env, so the agent plays back the solutions of the sample tasks. Its runs are\nmarked as scripted.\n"
      : "The agent uses Groq. Its spending limits are described in docs/decisions/0007.\n",
  );
}

main().catch((error) => {
  console.error(`\n${error.message}`);
  process.exit(1);
});
