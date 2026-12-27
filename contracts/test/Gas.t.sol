// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { Vm } from "forge-std/Vm.sol";

import { MarketTest } from "./utils/MarketTest.sol";

/// @notice PRD 12: a job costs at most 1.5 million gas over all parties.
/// @dev Isolation runs every call as its own transaction, so the numbers include the 21,000 base cost and
/// start from cold storage, like on a real chain.
contract GasTest is MarketTest {
    uint256 internal constant LIMIT = 1_500_000;
    uint256 internal total;

    /// forge-config: default.isolate = true
    function test_NFR_gasOfAWholeJobStaysUnderTheLimit() public {
        // The second job is measured. The first one pays for storage that is only created once.
        _play(false);
        _play(true);
        emit log_named_uint("gas per job, all parties", total);
        assertGt(total, 21_000 * 14, "isolation is off, so the numbers mean nothing");
        assertLe(total, LIMIT);
    }

    function _play(bool measured) internal {
        string memory description = _specDescription();
        uint256 expiry = _defaultExpiry();
        vm.prank(client);
        uint256 jobId = commerce.createJob(address(0), address(court), expiry, description, address(hook));
        _add(measured, "createJob");

        bytes memory acceptance = _signed(_offer(jobId, BUDGET), provider.key);
        vm.prank(client);
        commerce.setProvider(jobId, provider.addr, acceptance);
        _add(measured, "setProvider");
        vm.prank(client);
        commerce.setBudget(jobId, BUDGET, "");
        _add(measured, "setBudget");
        vm.prank(client);
        court.prepay(jobId);
        _add(measured, "prepay");
        vm.prank(client);
        commerce.fund(jobId, BUDGET, "");
        _add(measured, "fund");
        vm.prank(provider.addr);
        commerce.submit(jobId, PATCH_HASH, "");
        _add(measured, "submit");

        for (uint256 i = 0; i < verifiers.length; ++i) {
            bytes32 commitment = court.commitmentOf(jobId, verifiers[i], PASS, RESULT, _salt(verifiers[i]));
            vm.prank(verifiers[i]);
            court.commit(jobId, commitment);
            _add(measured, "commit");
        }
        for (uint256 i = 0; i < verifiers.length; ++i) {
            vm.prank(verifiers[i]);
            court.reveal(jobId, PASS, RESULT, _salt(verifiers[i]));
            _add(measured, "reveal");
        }
        court.finalize(jobId);
        _add(measured, "finalize");
        vm.prank(verifiers[0]);
        court.withdraw();
        _add(measured, "withdraw");
    }

    function _add(bool measured, string memory step) internal {
        Vm.Gas memory gas = vm.lastFrameGas();
        if (!measured) return;
        total += gas.gasTotalUsed;
        emit log_named_uint(step, gas.gasTotalUsed);
    }
}
