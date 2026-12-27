// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { Script } from "forge-std/Script.sol";

import { TestUSDC } from "./local/TestUSDC.sol";
import { MarketDeployer } from "./MarketDeployer.sol";

/// @notice Deploys the market to the local chain or to Base Sepolia, and writes deployments/<chainId>.json.
/// @dev Without `--broadcast` it only simulates. See docs/runbooks/deploy.md.
contract Deploy is Script, MarketDeployer {
    uint256 internal constant LOCAL = 31_337;
    uint256 internal constant BASE_SEPOLIA = 84_532;
    uint256 internal constant ONE = 1e6;

    error UnsupportedChain(uint256 chainId);

    function run() external returns (Market memory market) {
        // Test networks only. There is no flag to turn this off.
        if (block.chainid != LOCAL && block.chainid != BASE_SEPOLIA) revert UnsupportedChain(block.chainid);
        bool local = block.chainid == LOCAL;

        address[] memory panel = vm.envAddress("PAYONPASS_VERIFIERS", ",");
        address deployer = msg.sender;
        uint256 startBlock = block.number;

        vm.startBroadcast(deployer);
        IERC20 token = local ? new TestUSDC() : IERC20(vm.envAddress("PAYONPASS_USDC"));
        market = _deployMarket(
            MarketConfig({
                token: token,
                owner: vm.envOr("PAYONPASS_OWNER", deployer),
                treasury: vm.envOr("PAYONPASS_TREASURY", deployer),
                platformFeeBps: 200,
                panel: panel,
                quorum: panel.length / 2 + 1,
                commitDuration: 30 minutes,
                revealDuration: 15 minutes,
                feePerVote: ONE / 2,
                settlementWindow: 6 hours,
                maxBudget: 100 * ONE
            }),
            deployer
        );
        vm.stopBroadcast();

        _write(market, address(token), startBlock);
    }

    function _write(Market memory market, address token, uint256 startBlock) internal {
        string memory key = "deployment";
        vm.serializeUint(key, "chainId", block.chainid);
        vm.serializeUint(key, "startBlock", startBlock);
        vm.serializeAddress(key, "usdc", token);
        vm.serializeAddress(key, "commerce", address(market.commerce));
        vm.serializeAddress(key, "court", address(market.court));
        string memory json = vm.serializeAddress(key, "marketHook", address(market.hook));
        vm.createDir("./deployments", true);
        // Tests run several local chains at once and give each its own file.
        string memory name = vm.envOr("PAYONPASS_DEPLOYMENT_NAME", vm.toString(block.chainid));
        vm.writeJson(json, string.concat("./deployments/", name, ".json"));
    }
}
