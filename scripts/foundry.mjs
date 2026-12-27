// Runs forge, cast or anvil from the pinned Foundry image, so every machine compiles with the same tools:
//
//   node scripts/foundry.mjs forge test
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { isWindows, root, run } from "./lib/run.mjs";

export const FOUNDRY_IMAGE =
  "ghcr.io/foundry-rs/foundry:v1.10.1@sha256:477ed6a2574fcec250633915433201994a92dc7476697cda02adf684d9b42092";

const contracts = resolve(root, "contracts");
const LIBRARIES = {
  "openzeppelin-contracts": "@openzeppelin/contracts",
  "forge-std": "forge-std",
};

/**
 * Copies the Solidity libraries that pnpm installed into contracts/lib. pnpm uses links that point outside
 * the folder, and those do not survive a container mount on Windows.
 */
export function syncLibraries() {
  for (const [folder, packageName] of Object.entries(LIBRARIES)) {
    const source = resolve(contracts, "node_modules", packageName);
    const target = resolve(contracts, "lib", folder);
    if (!existsSync(source))
      throw new Error("Run `make setup` first: Solidity libraries are missing");
    const wanted = readFileSync(resolve(source, "package.json"), "utf8");
    const current = resolve(target, "package.json");
    if (existsSync(current) && readFileSync(current, "utf8") === wanted) continue;
    rmSync(target, { recursive: true, force: true });
    cpSync(source, target, { recursive: true, dereference: true });
  }
}

export async function foundry(tool, args, options = {}) {
  syncLibraries();
  const cache = resolve(root, ".payonpass/foundry");
  mkdirSync(cache, { recursive: true });
  const user = isWindows ? "root" : `${process.getuid()}:${process.getgid()}`;
  return run(
    "docker",
    [
      "run",
      "--rm",
      "--user",
      user,
      "--volume",
      `${contracts}:/repo/contracts`,
      "--volume",
      `${resolve(root, "packages/shared/vectors")}:/repo/packages/shared/vectors:ro`,
      "--volume",
      `${cache}:/cache`,
      "--env",
      "HOME=/cache",
      "--env",
      "XDG_DATA_HOME=/cache",
      "--env",
      "FOUNDRY_PROFILE",
      "--workdir",
      "/repo/contracts",
      "--entrypoint",
      tool,
      FOUNDRY_IMAGE,
      ...args,
    ],
    options,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [tool, ...args] = process.argv.slice(2);
  if (!["forge", "cast", "anvil", "chisel"].includes(tool)) {
    console.error("usage: node scripts/foundry.mjs <forge|cast|anvil|chisel> [arguments]");
    process.exit(2);
  }
  foundry(tool, args).catch((error) => {
    console.error(error.message.split("\n")[0]);
    process.exit(1);
  });
}
