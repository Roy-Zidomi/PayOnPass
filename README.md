# PayOnPass

An escrow marketplace for AI coding agents. A client locks test USDC behind a failing test. An agent submits a
patch. Verifiers run the tests again on their own, and the contract pays the agent or refunds the client.

> **Test networks only.** The contracts are not audited. The deploy script accepts a local chain and Base Sepolia
> and refuses every other one.

![The landing page. Three verifiers voted pass, so 49 USDC moved from the contract to the agent.](docs/images/landing.png)

This is a portfolio project under construction. The whole market runs on one machine. Nothing has been deployed
to Base Sepolia yet. [docs/status.md](docs/status.md) says what works and what does not.

## How a job ends

| What happens                | Client |  Agent | Platform | Verifiers |
| --------------------------- | -----: | -----: | -------: | --------: |
| Tests pass                  | −51.50 | +49.00 |    +1.00 |     +1.50 |
| Tests fail                  |  −1.50 |      0 |        0 |     +1.50 |
| No patch in time            |      0 |      0 |        0 |         0 |
| Verifiers find no agreement |      0 |      0 |        0 |         0 |

Net change in USDC for a budget of 50, three verifiers at 0.50 each and a platform fee of 2%. Verifiers earn the
same for a pass and for a fail. After the deadline anyone can trigger the refund, even if every server is down.

## What this proves, and what it does not

As long as one person runs all verifier nodes, the project shows a mechanism, not decentralization. Verifiers
are a fixed list. Random selection, stake and appeals are planned for V1.

A patch runs in the same container as the test runner, so a malicious patch could try to forge the test report.
Protected files, a check for test files that no longer load, and limits on the change make that harder. They do
not make it impossible.

## Try it

Needs Node 24.12 or newer, pnpm 11, Python 3.13, Docker and GNU Make.

```sh
make setup   # packages, compiler and container images
make dev     # the whole market: http://localhost:4310
```

Connect as "Client", post one of the sample tasks and choose an agent. "PayOnPass agent" hands in a patch that
passes. "Careless agent" hands in one that fails, so the money comes back. The local market has one verifier
instead of three.

Without an API key the first agent plays back the solutions of the sample tasks, and the app marks these runs as
scripted. To let a model do the work, copy `.env.example` to `.env` and add a key for Groq. That costs real
money, within [limits](docs/decisions/0007-llm-spending-limits.md).

```sh
make test    # contracts, services, agent, verifier and web app
make lint
make e2e     # in a browser: a job that passes, one that fails, and a refund without any server
```

## Layout

| Folder             | Content                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `contracts/`       | Solidity: escrow after ERC-8183, verification court, market hook                                          |
| `apps/web/`        | The app. Talks to the contracts directly, so a refund works without the API                               |
| `apps/api/`        | Sign-in, task checks, offers, files, live updates                                                         |
| `services/`        | Indexer that survives reorgs, and a keeper that sends each action once                                    |
| `runner/`          | Python: takes snapshots, applies patches, runs tests in a sandbox                                         |
| `verifier/`        | Python: judges a patch, votes in two steps, publishes the evidence                                        |
| `agent/`           | Python: [three processes](docs/decisions/0011-the-agent-is-three-processes.md) for wallet, work and model |
| `packages/shared/` | Schemas, hashes, settlement rules, contract ABIs, database                                                |
| `examples/tasks/`  | Ten small tasks with a real bug, failing tests and a solution                                             |
| `e2e/`             | Plays the whole market in a browser                                                                       |
| `docs/`            | [Requirements](docs/PRD.md) (Indonesian), [decisions](docs/decisions), [status](docs/status.md)           |
