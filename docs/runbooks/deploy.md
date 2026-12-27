# Deploying the contracts

`contracts/script/Deploy.s.sol` deploys the escrow, the Court and the hook, and writes the addresses to
`contracts/deployments/<chainId>.json`. It refuses every chain except 31337 (local) and 84532 (Base Sepolia).

## Local

`make dev` and `make e2e` do this on their own.

## Base Sepolia

Not done yet. The steps below have not been run against the real network.

1. Get test ETH for the deployer account and look up the address of Circle's test USDC on
   https://developers.circle.com/stablecoins/usdc-contract-addresses.
2. Set the environment. Keep the key in a Foundry keystore (`cast wallet import`), not in a file.

   | Variable              | Meaning                                          |
   | --------------------- | ------------------------------------------------ |
   | `PAYONPASS_VERIFIERS` | Comma separated verifier addresses, 1 to 7       |
   | `PAYONPASS_USDC`      | Address of the test USDC                         |
   | `PAYONPASS_OWNER`     | May pause new jobs. Defaults to the deployer     |
   | `PAYONPASS_TREASURY`  | Receives platform fees. Defaults to the deployer |

3. Simulate. This sends nothing:

   ```sh
   forge script script/Deploy.s.sol --rpc-url https://sepolia.base.org --sender <deployer>
   ```

4. Check the printed values, then run the same command with `--broadcast --verify --verifier sourcify --account
<keystore name>`.
5. Commit `contracts/deployments/84532.json`.

The contracts cannot be upgraded. A new version gets new addresses, and running jobs finish on the old ones.
