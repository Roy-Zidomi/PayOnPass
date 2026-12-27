// Prepares a fresh clone. Safe to run again: finished steps are quick.
import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { syncLibraries, FOUNDRY_IMAGE } from "./foundry.mjs";
import { IMAGES } from "./lib/images.mjs";
import { isWindows, pnpm, python, root, run } from "./lib/run.mjs";

const step = (text) => console.log(`\n== ${text}`);

async function findPython() {
  const candidates = isWindows
    ? [
        ["py", ["-3.13"]],
        ["python3.13", []],
        ["python", []],
      ]
    : [
        ["python3.13", []],
        ["python3", []],
      ];
  for (const [command, args] of candidates) {
    const version = await run(command, [...args, "-c", "import sys; print(sys.version_info[:2])"], {
      quiet: true,
    }).catch(() => "");
    if (version.includes("(3, 13)")) return [command, args];
  }
  throw new Error("Python 3.13 is required: https://www.python.org/downloads/");
}

async function main() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 24 || (major === 24 && minor < 12))
    throw new Error("Node 24.12 or newer is required");

  step("Checking Docker");
  await run("docker", ["info", "--format", "Docker {{.ServerVersion}}"]).catch(() => {
    throw new Error("Docker is not running. Start it and try again.");
  });

  step("Installing Node packages");
  await pnpm(["install", "--frozen-lockfile"]).catch((error) => {
    throw new Error(`${error.message}\nIs pnpm installed? npm install --global pnpm@11.29.1`);
  });
  syncLibraries();

  step("Installing Python packages");
  if (!existsSync(python)) {
    const [command, args] = await findPython();
    await run(command, [...args, "-m", "venv", resolve(root, ".venv")]);
  }
  await run(python, [
    "-m",
    "pip",
    "install",
    "--quiet",
    "--disable-pip-version-check",
    "--timeout",
    "120",
    "--requirement",
    "requirements.txt",
  ]);

  step("Pulling container images");
  for (const image of [FOUNDRY_IMAGE, ...Object.values(IMAGES)]) {
    const present = await run("docker", ["image", "inspect", image], { quiet: true }).then(
      () => true,
      () => false,
    );
    console.log(`${present ? "have" : "pull"} ${image.split("@")[0]}`);
    if (!present) await run("docker", ["pull", "--quiet", image]);
  }

  console.log("\nReady. Next: make test");
}

main().catch((error) => {
  console.error(`\nSetup stopped: ${error.message}`);
  process.exit(1);
});
