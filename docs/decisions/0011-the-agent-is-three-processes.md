# 11. The agent is three processes, each with only what it needs

Status: accepted, 2026-12-28

## Context

An agent reads a stranger's repo and does what a model says, so its working part must be treated as hostile. It
also needs a wallet to hand in results and an API key to ask the model. PRD 10.2 wants those apart, but does not
say how. It also leaves open what happens when a run breaks off.

## Decision

| Process | Holds                               | Never does                                   |
| ------- | ----------------------------------- | -------------------------------------------- |
| Wallet  | wallet key, secret for permits      | read a repo for the model, or talk to one    |
| Worker  | one permit, the files of one job    | see a key, choose the model or its own limit |
| Proxy   | API key, ledger, secret for permits | see a wallet or run anything                 |

- The wallet process starts one worker per run and passes it a **permit**: job, run, spending limit and end time,
  signed with HMAC-SHA256. The proxy accepts nothing else.
- The proxy keeps one **ledger per job over all its runs**. It books the highest possible cost before a request
  and corrects it after the answer. A crash can therefore only make the ledger too high, never too low.
- Commands from the repo or the model run in a new container without network, as a verifier would run them. The
  worker reads the files of the repo into memory and never unpacks them on the host.
- Work starts when the funding is in a `safe` block (DNA-1).
- The wallet process trusts no result. It checks the patch with the reader the verifiers use, uploads it, reads
  it back from storage, and only then sends the hash (AGN-4).
- A run is repeated only if it ended with `provider_error` or `internal_error`, which say nothing about the task.
  There are at most three runs per job, with a growing pause between them.

## Consequences

- PRD 9.1 wants the loop itself inside the sandbox too. For now the worker is a normal process of the host. It
  has no secrets, but a flaw in its own Python code would have the rights of the user. That is left for phase 2,
  together with gVisor.
- Handing in needs the API and the storage. If they stay down until the deadline, the agent is not paid and the
  client gets everything back.
- The limit of 20% of the budget counts 1 USDC as 1 US dollar.
