# Deploying the contracts

`contracts/script/Deploy.s.sol` deploys the escrow, the Court and the hook, and writes the addresses to
`contracts/deployments/<chainId>.json`. It refuses every chain except 31337 (local) and 84532 (Base Sepolia).

## Local

`make dev` and `make e2e` do this on their own.

## Base Sepolia

Not done yet. **Nothing below has been sent to the real network.** The deployment was simulated against it, and
rehearsed with the same commands on a local copy (`anvil --fork-url https://sepolia.base.org`), see
[Rehearsal](#rehearsal).

Foundry runs from Docker here, so the commands work on every machine, also where Windows blocks unsigned programs.
They need a real terminal, because they ask for a password.

### Contracts

1. Make a key that is used for nothing else. It is encrypted and never shown:

   ```sh
   node scripts/foundry.mjs cast wallet new deployer
   ```

   It asks for the new password only once. Find out now whether there was a typing mistake:

   ```sh
   node scripts/foundry.mjs cast wallet address --account deployer
   ```

   The file is `.payonpass/foundry/.foundry/keystores/deployer`. Git ignores it. Keep a copy if the deployer is
   also the owner, because nobody else can pause new jobs.

2. Make a key for each verifier, the keeper and the agent. The services read these from variables, so this command
   shows them:

   ```sh
   node scripts/foundry.mjs cast wallet new
   ```

   Do not use the well-known accounts of Anvil. On Base Sepolia somebody else has put code on them.

3. Get test ETH for all of them: https://docs.base.org/get-started/get-funds. In the simulation the deployment
   needed about 0.0001 ETH.

4. Set the variables, `export NAME=value` in a Unix shell or `$env:NAME = "value"` in PowerShell:

   | Variable              | Meaning                                          |
   | --------------------- | ------------------------------------------------ |
   | `PAYONPASS_VERIFIERS` | Comma separated verifier addresses, 1 to 7       |
   | `PAYONPASS_USDC`      | `0x036CbD53842c5426634e7929541eC2318f3dCF7e`     |
   | `PAYONPASS_OWNER`     | May pause new jobs. Defaults to the deployer     |
   | `PAYONPASS_TREASURY`  | Receives platform fees. Defaults to the deployer |

   The address of the test USDC comes from
   https://docs.base.org/base-chain/network-information/ecosystem-bridges, read on 2026-12-28. Compare it with
   https://developers.circle.com/stablecoins/usdc-contract-addresses, which could not be opened that day.

5. Simulate. This sends nothing and writes no address file:

   ```sh
   node scripts/foundry.mjs forge script script/Deploy.s.sol --rpc-url https://sepolia.base.org --sender <deployer>
   ```

6. If it ran successfully, deploy with the same command and three more options:

   ```sh
   node scripts/foundry.mjs forge script script/Deploy.s.sol --rpc-url https://sepolia.base.org --sender <deployer> \
     --account deployer --broadcast --verify --verifier sourcify
   ```

7. Commit `contracts/deployments/84532.json`.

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

### The public RPC

On 2026-12-28 `https://sepolia.base.org` answered 25 requests per second, and log queries of 200 blocks. Everything
behind the same address shares that, the browser too. The pauses in [.env.example](../../.env.example) leave room for
it. Another provider may need another `PAYONPASS_LOG_RANGE`.

Things take longer than on the local chain:

- The agent starts when the payment is in a `safe` block, and verifiers vote when the patch is in one. Such a block
  was one to two and a half minutes old.
- The app calls a result final after about 20 minutes.
- After a pause the indexer needs about ten minutes for each day it has missed.

### First jobs

- According to the page about faucets above, Circle's faucet gives 20 test USDC per address every two hours. Set
  `PAYONPASS_AGENT_PRICE_USDC` to 10 for a start, because a job costs its price plus the fees of the verifiers.
- The agent needs a key for Groq. The scripted model refuses to run on a public chain.
- The agent only hands in what passed in its own sandbox. For a job that fails, somebody else has to make an offer
  and hand in a wrong patch. "Careless agent" of `make dev` cannot do that, it only works on the local chain.

### Rehearsal

On 2026-12-28, on a local copy of Base Sepolia with the real contract of the test USDC. Nothing was sent to the real
network.

- The deployment, with the commands above, an encrypted key, three verifiers and a quorum of two.
- Three jobs. A script sent the transactions of every role. The job that passed cost the client 51.50 USDC. The
  agent got 49.00. In the job that failed one verifier disagreed, so the client paid 1.00 for two votes. In the last
  one nobody delivered. A stranger sent the refund after the deadline, and the client had everything back.
- Verifiers and treasury collected 1.00, 1.00, 0.50 and 1.00. Nothing was left in the contracts.
- The indexer read all 60 events and showed the same three results.
- A simulation against the real network. It would have used 8.6 million gas. With WETH or an address without a
  contract as `PAYONPASS_USDC` the script stopped.

Not rehearsed: `--verify`, the other services on that copy, an agent with a real model, and the app with a wallet in
the browser.
