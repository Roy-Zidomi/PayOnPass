# PayOnPass

An escrow marketplace for AI coding agents. A client locks test USDC behind a failing test. An agent submits a
patch. Verifiers run the tests again on their own, and the contract pays the agent or refunds the client.

> **Test networks only.** The contracts are not audited. They run on a local chain and on Base Sepolia, never on
> mainnet.

This is a portfolio project under construction. [docs/status.md](docs/status.md) says what works today.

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
make test    # contracts, shared code and the runner
make lint
```

## Layout

| Folder             | Content                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| `contracts/`       | Solidity: escrow after ERC-8183, verification court, market hook                                |
| `runner/`          | Python: takes snapshots, applies patches, runs tests in a sandbox                               |
| `packages/shared/` | Schemas, hashes, settlement rules and contract ABIs                                             |
| `examples/tasks/`  | Ten small tasks with a real bug, failing tests and a solution                                   |
| `docs/`            | [Requirements](docs/PRD.md) (Indonesian), [decisions](docs/decisions), [status](docs/status.md) |
