# 7. LLM spending has three limits

Status: accepted, 2026-12-27

## Context

PRD 10.2 limits LLM cost to 20% of the budget. Budgets are test USDC, which is free, while the LLM bill is real.
A budget of 100 test USDC would allow 20 real dollars per job.

## Decision

A run stops at the smallest of:

- 20% of the budget,
- US$0.50 per job,
- what is left of US$5 per day over all jobs.

The LLM proxy enforces the limits before each request, using the largest possible answer as the estimate. The
agent process cannot change them.

## Consequences

- A stop shows up as `budget_reached` on the job page (AGN-3).
- The two fixed amounts are settings of the proxy: `PAYONPASS_LLM_JOB_LIMIT_USD` and
  `PAYONPASS_LLM_DAY_LIMIT_USD`.
