// Runs forge, cast or anvil from the pinned Foundry image, so every machine compiles with the same tools:
//
//   node scripts/foundry.mjs forge test
//
// Keys made with `cast wallet new <name>` are encrypted and stay in .payonpass/foundry/.foundry/keystores.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import images from "./lib/images.json" with { type: "json" };
import { isWindows, root, run } from "./lib/run.mjs";

const contracts = resolve(root, "contracts");
/** Passed on when they are set. FOUNDRY_PROFILE, and what script/Deploy.s.sol reads. */
const VARIABLES = [
  "FOUNDRY_PROFILE",
  "PAYONPASS_VERIFIERS",
  "PAYONPASS_USDC",
  "PAYONPASS_OWNER",
  "PAYONPASS_TREASURY",
];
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

/** `terminal` lets Foundry ask for a password. */
export async function foundry(tool, args, { terminal = false, ...options } = {}) {
  syncLibraries();
  const cache = resolve(root, ".payonpass/foundry");
  mkdirSync(cache, { recursive: true });
  const user = isWindows ? "root" : `${process.getuid()}:${process.getgid()}`;
  return run(
    "docker",
    [
      "run",
      "--rm",
      ...(terminal ? ["--interactive", "--tty"] : []),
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
      ...VARIABLES.flatMap((name) => ["--env", name]),
      "--workdir",
      "/repo/contracts",
      "--entrypoint",
      tool,
      images.foundry,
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
  const terminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  foundry(tool, args, { terminal }).catch((error) => {
    console.error(error.message.split("\n")[0]);
    process.exit(1);
  });
}
