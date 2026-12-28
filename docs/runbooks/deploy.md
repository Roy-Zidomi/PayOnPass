# Deploying the contracts

`contracts/script/Deploy.s.sol` deploys the escrow, the Court and the hook, and writes the addresses to
`contracts/deployments/<chainId>.json`. It refuses every chain except 31337 (local) and 84532 (Base Sepolia).

## Local

`make dev` and `make e2e` do this on their own.

## Base Sepolia

Not done yet. **Nothing below has been run against the real network.**

### Contracts

1. Get test ETH for the deployer, the verifiers, the keeper and the agent. Faucets:
   https://docs.base.org/get-started/get-funds. The agent and the verifiers pay for their own transactions.
2. Set the environment. Keep the key in a Foundry keystore (`cast wallet import`), not in a file.

   | Variable              | Meaning                                          |
   | --------------------- | ------------------------------------------------ |
   | `PAYONPASS_VERIFIERS` | Comma separated verifier addresses, 1 to 7       |
   | `PAYONPASS_USDC`      | `0x036CbD53842c5426634e7929541eC2318f3dCF7e`     |
   | `PAYONPASS_OWNER`     | May pause new jobs. Defaults to the deployer     |
   | `PAYONPASS_TREASURY`  | Receives platform fees. Defaults to the deployer |

   The address of the test USDC comes from
   https://docs.base.org/base-chain/network-information/ecosystem-bridges, read on 2026-12-28. Compare it with
   https://developers.circle.com/stablecoins/usdc-contract-addresses, which could not be opened that day.

3. Simulate. This sends nothing:

   ```sh
   forge script script/Deploy.s.sol --rpc-url https://sepolia.base.org --sender <deployer>
   ```

4. Check the printed values, then run the same command with `--broadcast --verify --verifier sourcify --account
<keystore name>`.
5. Commit `contracts/deployments/84532.json`.

The contracts cannot be upgraded. A new version gets new addresses, and running jobs finish on the old ones.

### Services

1. Create a PostgreSQL database and a bucket. Everyone must be allowed to read objects (`s3:GetObject`) and to
   list the bucket (`s3:ListBucket`). Without the second, S3 says "forbidden" instead of "not found". A verifier
   then keeps asking until the voting time is over, instead of voting INVALID.
2. Start each process with only the variables that [.env.example](../../.env.example) lists for it, from the root of
   the repo:

   | Process                   | Command                                       |
   | ------------------------- | --------------------------------------------- |
   | Indexer                   | `node services/indexer/src/main.ts`           |
   | Keeper                    | `node services/keeper/src/main.ts`            |
   | API                       | `node apps/api/src/main.ts`                   |
   | Verifier, one per address | `python -m payonpass_verifier`                |
   | LLM proxy                 | `python -m payonpass_agent.proxy`             |
   | Agent                     | `python -m payonpass_agent`                   |
   | Web                       | `next build`, then `next start` in `apps/web` |

   The Python commands need `PYTHONPATH=runner:packages/shared/python:verifier:agent`. API, verifier and agent need
   Docker.

3. Verifiers collect their fees with `python -m payonpass_verifier withdraw`.

### First jobs

- According to the page about faucets above, Circle's faucet gives 20 test USDC per address every two hours. Set
  `PAYONPASS_AGENT_PRICE_USDC` to 10 for a start, because a job costs its price plus the fees of the verifiers.
- The agent needs a key for Groq. The scripted model refuses to run on a public chain.
- The agent only hands in what passed in its own sandbox. For a job that fails, somebody else has to make an offer
  and hand in a wrong patch. "Careless agent" of `make dev` cannot do that, it only works on the local chain.
