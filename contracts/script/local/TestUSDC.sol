// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice Stand-in for USDC in tests and on the local chain. Anyone can mint, so it is worth nothing.
/// @dev Never deployed to Base Sepolia, where the market uses Circle's test USDC.
contract TestUSDC is ERC20 {
    constructor() ERC20("Test USDC", "USDC") { }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
