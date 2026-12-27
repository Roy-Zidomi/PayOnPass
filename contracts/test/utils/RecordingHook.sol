// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { IACPHook } from "../../src/interfaces/IACPHook.sol";

/// @notice Records callbacks and can be told to fail, to test the escrow without the market policy.
contract RecordingHook is IACPHook {
    struct Call {
        bool before;
        uint256 jobId;
        bytes4 selector;
        bytes data;
    }

    Call[] public calls;
    bool public failBefore;
    bool public failAfter;

    error HookFailed();

    function setFailure(bool before_, bool after_) external {
        failBefore = before_;
        failAfter = after_;
    }

    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata data) external {
        if (failBefore) revert HookFailed();
        calls.push(Call(true, jobId, selector, data));
    }

    function afterAction(uint256 jobId, bytes4 selector, bytes calldata data) external {
        if (failAfter) revert HookFailed();
        calls.push(Call(false, jobId, selector, data));
    }

    function callCount() external view returns (uint256) {
        return calls.length;
    }
}
