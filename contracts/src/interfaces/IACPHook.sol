// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @title IACPHook
/// @notice Hook interface of ERC-8183. Only these two functions are normative.
/// @dev Source: https://eips.ethereum.org/EIPS/eip-8183 (draft, read on 2026-12-27).
interface IACPHook {
    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata data) external;
    function afterAction(uint256 jobId, bytes4 selector, bytes calldata data) external;
}
