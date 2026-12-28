// Every check of the repo, by name. Used by test.mjs, lint.mjs and the CI workflow.
import { python } from "./run.mjs";

const node = process.execPath;
const forge = (name, ...args) => ({
  name,
  command: node,
  args: ["scripts/foundry.mjs", "forge", ...args],
});
const pytest = (name, ...args) => ({
  name,
  command: python,
  args: ["-m", "pytest", "-q", ...args],
});
const pnpm = (name, ...args) => ({ name, command: "pnpm", args });

export const TESTS = {
  contracts: [
    forge("contracts: unit and fuzz", "test", "--no-match-contract", "InvariantsTest"),
    forge("contracts: invariants", "test", "--match-contract", "InvariantsTest"),
  ],
  shared: [pnpm("shared", "--filter", "@payonpass/shared", "test")],
  services: [
    pnpm("indexer", "--filter", "@payonpass/indexer", "test"),
    pnpm("keeper", "--filter", "@payonpass/keeper", "test"),
  ],
  api: [pnpm("api", "--filter", "@payonpass/api", "test")],
  web: [pnpm("web", "--filter", "@payonpass/web", "test")],
  runner: [
    pytest("runner: unit", "runner/tests", "-m", "not docker"),
    pytest("runner: sandbox escape", "runner/tests/test_sandbox.py", "-m", "docker"),
    pytest("runner: verify", "runner/tests/test_verify.py", "-m", "docker"),
  ],
  verifier: [
    pytest("verifier: votes", "verifier/tests/test_votes.py"),
    pytest("verifier: judge", "verifier/tests/test_judge.py"),
  ],
  agent: [
    pytest("agent: proxy and loop", "agent/tests/test_limits.py", "agent/tests/test_loop.py"),
    pytest("agent: worker", "agent/tests/test_worker.py"),
    pytest("agent: wallet", "agent/tests/test_wallet.py"),
  ],
};

/** Groups that use the compiled contracts. */
export const NEED_CONTRACTS = ["contracts", "services", "api", "verifier", "agent"];

export const LINTS = {
  contracts: [
    forge("solidity format", "fmt", "--check"),
    forge("solidity lint", "lint", "src", "script", "--deny", "warnings"),
  ],
  typescript: [
    pnpm("eslint", "lint"),
    pnpm("prettier", "format:check"),
    pnpm("typecheck", "typecheck"),
  ],
  python: [
    { name: "ruff", command: python, args: ["-m", "ruff", "check", "."] },
    { name: "ruff format", command: python, args: ["-m", "ruff", "format", "--check", "."] },
    { name: "mypy", command: python, args: ["-m", "mypy"] },
  ],
};

export function pick(groups, names) {
  const wanted = names.length > 0 ? names : Object.keys(groups);
  return wanted.flatMap((name) => {
    if (!groups[name]) {
      console.error(`Unknown group ${name}. Choose from: ${Object.keys(groups).join(", ")}`);
      process.exit(2);
    }
    return groups[name];
  });
}
