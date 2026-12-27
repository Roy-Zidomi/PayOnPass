// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { CommonBase } from "forge-std/Base.sol";

import { AgenticCommerce } from "../src/AgenticCommerce.sol";
import { MarketHook } from "../src/MarketHook.sol";
import { VerificationCourt } from "../src/VerificationCourt.sol";

/// @notice Deploys the three market contracts. Shared by the scripts and the tests, so both use one wiring.
abstract contract MarketDeployer is CommonBase {
    struct MarketConfig {
        IERC20 token;
        address owner;
        address treasury;
        uint256 platformFeeBps;
        address[] panel;
        uint256 quorum;
        uint256 commitDuration;
        uint256 revealDuration;
        uint256 feePerVote;
        uint256 settlementWindow;
        uint256 maxBudget;
    }

    struct Market {
        AgenticCommerce commerce;
        VerificationCourt court;
        MarketHook hook;
    }

    /// @param deployer Account that sends the three creations, used to predict the hook address.
    function _deployMarket(MarketConfig memory config, address deployer)
        internal
        returns (Market memory market)
    {
        address predictedHook = vm.computeCreateAddress(deployer, vm.getNonce(deployer) + 2);

        market.commerce =
            new AgenticCommerce(config.token, config.treasury, config.platformFeeBps, config.owner);
        market.court = new VerificationCourt(
            market.commerce,
            MarketHook(predictedHook),
            config.panel,
            config.quorum,
            config.commitDuration,
            config.revealDuration,
            config.feePerVote
        );
        market.hook = new MarketHook(market.commerce, market.court, config.settlementWindow, config.maxBudget);

        require(address(market.hook) == predictedHook, "MarketDeployer: hook address mismatch");
    }
}
