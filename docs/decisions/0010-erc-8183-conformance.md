# 10. How the escrow follows ERC-8183

Status: accepted, 2026-12-27

## Context

ERC-8183 is a draft. Its text and its sample code disagree in several places, and the PRD says to follow the
text, fix its version and list the differences. The text used here is `ERCS/erc-8183.md` from the `master` branch
of https://github.com/ethereum/ERCs, read on 2026-12-27.

## Where text and sample code differ

| Topic          | Text (followed here)                          | Sample code                                 |
| -------------- | --------------------------------------------- | ------------------------------------------- |
| `fund`         | `fund(jobId, expectedBudget, optParams)`      | no `expectedBudget`                         |
| `setProvider`  | calls the hook                                | does not                                    |
| `setBudget`    | client or provider                            | provider only                               |
| Budget of zero | `fund` reverts                                | allowed, and `submit` works without funding |
| Hook data      | the arguments, for `fund` the raw `optParams` | starts with the caller                      |
| `createJob`    | no hook call                                  | calls `afterAction`                         |

## Choices the text leaves open

- Each hook call may use at most 1,000,000 gas. If it fails, the whole action is rolled back.
- `claimRefund` never calls the hook and is never paused.
- The platform fee is fixed at deployment. It is collected in the contract and sent to the treasury by
  `withdrawFees`, so a treasury that cannot receive tokens does not block a payout.
- Meta transactions (ERC-2771), which the text recommends, are not supported.

## Additions

- `JobDescribed` carries the hook and the description, which the standard `JobCreated` event leaves out.
- `PlatformFeeAccrued` and `PlatformFeesWithdrawn` make the fee visible to an indexer.
- `descriptionOf(jobId)` returns the description, so that `getJob` stays cheap for other contracts.
