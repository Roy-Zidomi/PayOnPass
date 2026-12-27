# Status

Updated 2026-12-27. Phases refer to section 14 of the [PRD](PRD.md).

## Works

- **Contracts.** Escrow, Court and hook with the MVP rules. Unit, fuzz and invariant tests pass. One job costs
  about 1.23 million gas over all parties, the limit is 1.5 million.
- **Runner.** Snapshots, strict patches, sandboxed test runs, preflight and evidence. Ten sample tasks.

## Does not work yet

- API, indexer, keeper, verifier, agent and web app.
- Base Sepolia. The deploy script exists, nothing has been deployed.

## Next

The services, on the local chain.
