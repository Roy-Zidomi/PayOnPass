import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";

import { root, shellCommand } from "./run.mjs";

/**
 * Runs named commands in parallel. Each one prints its output in one block when it ends, so the logs stay
 * readable. Exits with code 1 if any of them failed, after all of them finished.
 *
 * @param {{ name: string, command: string, args: string[], env?: Record<string, string>, cwd?: string }[]} tasks
 */
export async function runAll(
  tasks,
  { limit = Math.max(2, Math.floor(availableParallelism() / 4)) } = {},
) {
  const queue = [...tasks];
  const failed = [];
  const worker = async () => {
    for (let task = queue.shift(); task; task = queue.shift()) {
      const started = Date.now();
      const { code, output } = await capture(task);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      const mark = code === 0 ? "ok  " : "FAIL";
      console.log(`${mark} ${task.name} (${seconds}s)`);
      if (code !== 0 || process.env.VERBOSE) console.log(indent(output));
      if (code !== 0) failed.push(task.name);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  if (failed.length > 0) {
    console.error(`\n${failed.length} of ${tasks.length} failed: ${failed.join(", ")}`);
    process.exit(1);
  }
  console.log(`\n${tasks.length} of ${tasks.length} passed`);
}

function capture({ command, args, env, cwd }) {
  return new Promise((done) => {
    const start = shellCommand(command, args);
    const child = spawn(start.command, start.args, {
      cwd: cwd ?? root,
      env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", ...env },
      shell: start.shell,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", (error) => done({ code: 1, output: `${output}\n${error.message}` }));
    child.on("close", (code) => done({ code, output }));
  });
}

function indent(text) {
  return text
    .trimEnd()
    .split("\n")
    .map((line) => `     ${line}`)
    .join("\n");
}
