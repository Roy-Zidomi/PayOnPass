# 5. Unused verification fees go back to the client

Status: accepted, 2026-12-27

## Context

The client prepays one fee per panel seat. The PRD says that votes matching the quorum are paid, but not what
happens to the fee of a vote that did not match, was never opened, or belongs to a job that expired.

## Decision

`VerificationCourt` pays the matching votes and returns the rest to the client in the same transaction. With no
quorum, no submission or a cancelled job, that is the full amount.

## Consequences

- The client never loses more than the fees of votes that agreed.
- No insurance fund is needed in the MVP. It arrives with bonds in V1.
- If the token refuses the transfer to the client, the amount becomes a credit that the client can withdraw. A
  blocked client can therefore not stop a payout.
