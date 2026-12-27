# 6. INV-4 and INV-6 hold for jobs with the official Court and hook

Status: accepted, 2026-12-27

## Context

ERC-8183 allows any evaluator and any hook. INV-4 (no completion without a PASS from the Court) and INV-6 (no
submission after `submitDeadline`) cannot hold for a job whose creator chose another evaluator or no hook.

## Decision

Both invariants are claimed and tested for jobs whose evaluator is `VerificationCourt` and whose hook is
`MarketHook`. The Court refuses all other jobs (TGS-4). The app and the indexer do not show them.

INV-1, INV-2, INV-3 and INV-5 hold for every job in the escrow, including those with a hostile hook.
