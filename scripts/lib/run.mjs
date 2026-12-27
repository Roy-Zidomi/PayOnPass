import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const isWindows = process.platform === "win32";

/** Runs a command without a shell, so arguments are never interpreted. Rejects on a non-zero exit code. */
export function run(command, args, options = {}) {
  const { quiet = false, ...spawnOptions } = options;
  return new Promise((done, fail) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit",
      ...spawnOptions,
    });
    let output = "";
    child.stdout?.on("data", (chunk) => (output += chunk));
    child.stderr?.on("data", (chunk) => (output += chunk));
    child.on("error", fail);
    child.on("close", (code) => {
      if (code === 0) done(output);
      else fail(new Error(`${command} ${args.join(" ")} exited with code ${code}\n${output}`));
    });
  });
}

/**
 * pnpm is a .cmd file on Windows, which Node only starts through a shell. The arguments are ours and hold no
 * spaces, so joining them is safe.
 */
export function shellCommand(command, args) {
  return isWindows && command === "pnpm"
    ? { command: [command, ...args].join(" "), args: [], shell: true }
    : { command, args, shell: false };
}

export function pnpm(args, options = {}) {
  const { command, args: rest, shell } = shellCommand("pnpm", args);
  return run(command, rest, { shell, ...options });
}

export const python = resolve(root, isWindows ? ".venv/Scripts/python.exe" : ".venv/bin/python");
