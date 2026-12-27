# 3. The hook checks the signed offer

Status: accepted, 2026-12-27

## Context

PNW-3 requires that provider and price on-chain match the offer. ERC-8183 lets the client call `setProvider` and
`setBudget` with any values, so a check in the API alone proves nothing.

## Decision

`setProvider` carries the EIP-712 offer and its signature in `optParams`. `MarketHook` verifies the signature,
the job id, the provider, the price limit and the expiry, and stores price and work time. `setBudget` must then
equal that price, and `fund` needs the promised work time to be still available.

The offer also contains the hash of the specification. Job ids are counters, so a reorg can give an id to
another job. With the hash inside, an offer cannot be used for a task the agent has never seen.

## Consequences

- Smart contract wallets can make offers too, through ERC-1271.
- Accepting an offer costs about 108,000 gas.
