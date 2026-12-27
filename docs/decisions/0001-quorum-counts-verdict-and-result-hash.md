# 1. A quorum is equal verdict and equal result hash

Status: accepted, 2026-12-27

## Context

VRF-3 asks for "2 of 3 equal votes". It does not say what makes two votes equal. If only the verdict counts, a
verifier can vote PASS with any result hash and still be paid, although nobody could use its evidence.

## Decision

Two votes are equal when both the verdict and the `resultHash` are equal. Only votes equal to the winning pair
are paid.

## Consequences

- Evidence must be the same on every honest machine, so it holds no durations, timestamps or messages
  (PRD 8.2). `examples/tasks/expected-results.json` checks this on every change.
- A test that gives different results on different machines leads to no quorum. The job then ends as
  inconclusive and the client gets everything back.
- This raises the bar for lazy verifiers but does not stop them. The hash of "every required test passed three
  times" can be computed without running anything. Canary jobs (VRF-5, V1) are what catches that.
