# 2. Verifiers use a snapshot of the repo, not GitHub

Status: accepted, 2026-12-27

## Context

The PRD lets verifiers fetch `baseCommit` themselves. A client could delete the repo, or make it private, after
seeing the patch. Every verifier would then vote INVALID, the client would get a refund, and keep the patch.

## Decision

Preflight reads the commit once and stores the files as a tar file. Its SHA-256 is part of the specification as
`repo.snapshotSha256`, so it is covered by the hash on-chain. Verifiers and agents use this file.

The tar file is deterministic: sorted paths, no timestamps, no owners. Anyone with the repo can rebuild it from
`baseCommit` and compare the hash.

## Consequences

- The platform has to keep snapshots until a job is settled. If the file is gone for everyone, the verdict is
  INVALID. If storage is only unreachable, verifiers wait and do not vote.
- Links and submodules are refused, because their content is not part of the commit.
