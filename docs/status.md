# Status

Updated 2026-12-28. Phases and requirement IDs refer to the [PRD](PRD.md).

| Phase            | Exit criterion                                                           | State                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0. Foundation    | Ten tasks give the same `resultHash` on three machines                   | **Met** on Windows x86-64, Linux x86-64 and Linux ARM64. CI repeats the last two on every push                                                    |
| 1. Thinnest path | One job passes and one fails **on the testnet**, with the right balances | **Not met.** Both work on the local chain with `make e2e`. Nothing has been deployed. The deployment is [rehearsed](runbooks/deploy.md#rehearsal) |

## Works

All of it on one machine, with a local chain.

- **Contracts.** Escrow, Court and hook with the MVP rules. Tests cover who gets what in nine scenarios (PRD 8.4),
  and check the invariants of PRD 11.2 on random sequences of actions. INV-7 needs stake, which comes in V1.
- **Indexer and keeper.** The indexer rolls back after a reorg. The keeper stores a transaction before it sends it,
  so a crash or a second keeper never pays twice.
- **API.** Sign-in with a wallet, checks of a task before it is posted, signed offers, files, live updates.
- **Verifier.** Runs the tests three times without a network, votes in two steps, publishes its evidence.
- **Agent.** Makes offers, works in a sandbox within limits, and hands in only patches that passed.
- **Web app.** Post a task, choose an offer, pay, follow the job, cancel, refund. If the servers are gone, the job
  page reads the contract directly and still offers the refund. Every page passes axe on a desktop and on a phone
  size. A test cancels a job with the keyboard alone. The other steps have no automatic keyboard test.

Tests carry the ID of the requirement they prove. `git grep TGS1` finds the tests for TGS-1.

## Does not work yet

These P0 requirements are open:

- **AGN-1, the agent solves a sample task.** No real model has solved one. There was no API key, so every run so far
  played back a known solution and is marked as scripted. The adapter for Groq has only talked to a fake server.
- **OPS-2, notifications and webhooks.** Not started.
- **DNA-4, refund without our servers.** Tested with every service dead, but from a page of the app that was still
  open. The PRD asks for a block explorer, which the local chain does not have.
- **VRF-3, two of three verifiers.** Works in the contract tests. The local market runs one verifier, as planned for
  phase 1.

Left for phase 2: Temporal, gVisor, a trace across all services, chaos tests, alarms. Until then the services
recover on their own from what is on the chain and in the database.

Of PRD 12, the load on the API is not measured. The indexer was measured for one minute on the real Base Sepolia,
following three system contracts through the public RPC: 95% of the time its newest block was at most 4.2 seconds
old. The goal is 5.

## Known limits

- A patch runs in the same container as the test runner. It could try to forge the report. See the
  [README](../README.md#what-this-proves-and-what-it-does-not).
- A lazy verifier can guess the result hash of a pass. See [decision 1](decisions/0001-quorum-counts-verdict-and-result-hash.md).
- The worker of the agent is a process of the host. See [decision 11](decisions/0011-the-agent-is-three-processes.md).
- Only projects that are tested with Vitest can be posted. See [decision 9](decisions/0009-groq-and-vitest-first.md).
- Verifiers and the agent look at every unfinished job in every turn, one request each. A few dozen at once would use
  up what the public RPC allows. Abandoned jobs are dropped when they expire.

## Decisions

Twelve so far, in [decisions](decisions). The latest one explains how the indexer keeps up with five blocks per
second.

## Next

1. Add a Groq key and let the agent solve a sample task (AGN-1).
2. Deploy to Base Sepolia by the [runbook](runbooks/deploy.md), then run one job that passes and one that fails.
3. Phase 2.
