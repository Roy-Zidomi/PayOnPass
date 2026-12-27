// Runs Slither on the contracts. Fails on findings of high severity (PRD 12).
//
// The medium findings are all `reentrancy-no-eth`, a write after an external call:
// - Six in the escrow. ERC-8183 wants beforeAction to run before the state changes. Every function that calls a
//   hook is nonReentrant, and createJob, which is not, only writes to a new job.
// - One in the court. finalize adds a credit when the token refuses the transfer to the client. Every function
//   that touches credits is nonReentrant.
import { resolve } from "node:path";

import { foundry } from "./foundry.mjs";
import { root, run } from "./lib/run.mjs";

const IMAGE = "payonpass-slither:0.11.6";
const SOLC = "0.8.39";

// Compiling downloads the Linux compiler that Slither needs into .payonpass/foundry.
await foundry("forge", ["build"], { quiet: true });
await run(
  "docker",
  [
    "build",
    "--quiet",
    "--tag",
    IMAGE,
    "--file",
    "scripts/docker/slither.Dockerfile",
    "scripts/docker",
  ],
  { quiet: true },
);
await run("docker", [
  "run",
  "--rm",
  "--network",
  "none",
  // Without foundry.toml, because Slither would then look for forge.
  "--volume",
  `${resolve(root, "contracts/src")}:/repo/src:ro`,
  "--volume",
  `${resolve(root, "contracts/lib")}:/repo/lib:ro`,
  "--volume",
  `${resolve(root, ".payonpass/foundry/svm")}:/svm:ro`,
  IMAGE,
  // The Court imports the escrow and the hook, so this covers all three.
  "src/VerificationCourt.sol",
  "--solc",
  `/svm/${SOLC}/solc-${SOLC}`,
  "--solc-args",
  "--evm-version cancun --optimize",
  "--solc-remaps",
  "@openzeppelin/contracts/=lib/openzeppelin-contracts/",
  "--filter-paths",
  "lib/",
  "--exclude-low",
  "--exclude-informational",
  "--exclude-optimization",
  "--fail-high",
  ...process.argv.slice(2),
]).catch((error) => {
  console.error(error.message.split("\n")[0].slice(-40));
  process.exit(1);
});
