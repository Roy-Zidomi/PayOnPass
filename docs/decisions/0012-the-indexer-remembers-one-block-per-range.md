# 12. The indexer remembers one block per range, not every block

Status: accepted, 2026-12-28

## Context

PRD 9.3 lets the indexer store block hashes, so that it notices a reorg. The first version stored the hash of every
block that was not final. That was written for a chain with a block every two seconds.

Since [Denim](https://docs.base.org/upgrades/denim/200ms-blocks), active on Base Sepolia since October 21, 2026, Base
makes a block every 200 ms. About 5,900 blocks were not final on 2026-12-28. The public RPC answered 25 requests per
second and allowed 200 blocks per log query. Every start would have kept it busy for four minutes, and following the
chain would have taken five more requests per second forever.

## Decision

- The chain is read in ranges of at most 200 blocks (`PAYONPASS_LOG_RANGE`). Only the last block of a range is
  remembered, and one range always ends at the finalized block.
- The order of the requests makes up for the missing hashes:
  1. the last block of the range,
  2. the last block of the range before it, which must still have the hash we know,
  3. the logs, and the blocks of the events in them.
- If the chain changes after step 1, that last block is not part of it any more. The next turn notices, goes back to
  the newest remembered block that still is, and reads everything after it again.

## Consequences

- Reading 6,500 blocks of the real Base Sepolia took 99 requests and 28 seconds. After that every turn needs five.
- A reorg makes the indexer read up to one range more than necessary.
- A test puts a reorg in front of every single request of a turn and compares the result with a fresh index.
- A chain that switches to another branch and back within one turn could fool it. The version before would have
  noticed that in most cases. On Base, where one sequencer makes all blocks, this is not expected.
- A rebuild reads the whole chain again. With the public RPC that takes about ten minutes for each day.
