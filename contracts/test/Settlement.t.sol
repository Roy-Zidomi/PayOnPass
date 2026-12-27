// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { IVerificationCourt } from "../src/interfaces/IVerificationCourt.sol";
import { MarketTest } from "./utils/MarketTest.sol";

/// @notice Replays packages/shared/vectors/settlement.json against the contracts.
contract SettlementTest is MarketTest {
    struct Balances {
        int256 client;
        int256 agent;
        int256 platform;
        int256 verifiers;
    }

    function test_PRD84_settlementVectors() public {
        string memory json = vm.readFile("../packages/shared/vectors/settlement.json");
        assertEq(vm.parseJsonUint(json, ".params.budget"), BUDGET);
        assertEq(vm.parseJsonUint(json, ".params.platformFeeBps"), PLATFORM_FEE_BPS);
        assertEq(vm.parseJsonUint(json, ".params.feePerVote"), FEE_PER_VOTE);
        assertEq(vm.parseJsonUint(json, ".params.panelSize"), court.panelSize());
        assertEq(vm.parseJsonUint(json, ".params.quorum"), court.quorum());

        uint256 count = vm.parseJsonUint(json, ".count");
        for (uint256 i = 0; i < count; ++i) {
            string memory path = string.concat(".scenarios[", vm.toString(i), "]");
            _replay(json, path);
        }
        assertFalse(vm.keyExistsJson(json, string.concat(".scenarios[", vm.toString(count), "]")), "count");
    }

    function _replay(string memory json, string memory path) internal {
        string memory id = vm.parseJsonString(json, string.concat(path, ".id"));
        string[] memory votes = vm.parseJsonStringArray(json, string.concat(path, ".votes"));
        Balances memory start = _balances();

        uint256 jobId = _fundedJob();
        if (votes.length == 0) {
            vm.warp(hook.submitDeadline(commerce.getJob(jobId).expiredAt) + 1);
            court.rejectNoSubmission(jobId);
        } else {
            _submit(jobId);
            _playVotes(jobId, votes);
            court.finalize(jobId);
        }
        _collect();

        Balances memory end = _balances();
        string memory delta = string.concat(path, ".delta");
        assertEq(end.client - start.client, vm.parseJsonInt(json, string.concat(delta, ".client")), id);
        assertEq(end.agent - start.agent, vm.parseJsonInt(json, string.concat(delta, ".agent")), id);
        assertEq(end.platform - start.platform, vm.parseJsonInt(json, string.concat(delta, ".platform")), id);
        assertEq(
            end.verifiers - start.verifiers, vm.parseJsonInt(json, string.concat(delta, ".verifiers")), id
        );
        assertEq(usdc.balanceOf(address(commerce)), 0, "escrow must be empty");
        assertEq(usdc.balanceOf(address(court)), 0, "court must be empty");
    }

    function _playVotes(uint256 jobId, string[] memory votes) internal {
        for (uint256 i = 0; i < votes.length; ++i) {
            if (_isSilent(votes[i])) continue;
            (IVerificationCourt.Verdict verdict, bytes32 result) = _parse(votes[i]);
            _commit(jobId, verifiers[i], verdict, result);
        }
        // With every vote locked the reveal phase is already running. Otherwise it starts at the deadline.
        IVerificationCourt.Round memory round = court.roundOf(jobId);
        if (round.commits < court.panelSize()) vm.warp(round.commitDeadline + 1);
        for (uint256 i = 0; i < votes.length; ++i) {
            if (_isSilent(votes[i])) continue;
            (IVerificationCourt.Verdict verdict, bytes32 result) = _parse(votes[i]);
            _reveal(jobId, verifiers[i], verdict, result);
        }
    }

    function _collect() internal {
        for (uint256 i = 0; i < verifiers.length; ++i) {
            if (court.creditOf(verifiers[i]) == 0) continue;
            vm.prank(verifiers[i]);
            court.withdraw();
        }
        if (commerce.accruedFees() > 0) commerce.withdrawFees();
    }

    function _balances() internal view returns (Balances memory b) {
        b.client = int256(usdc.balanceOf(client));
        b.agent = int256(usdc.balanceOf(provider.addr));
        b.platform = int256(usdc.balanceOf(treasury));
        for (uint256 i = 0; i < verifiers.length; ++i) {
            b.verifiers += int256(usdc.balanceOf(verifiers[i]));
        }
    }

    function _isSilent(string memory vote) internal pure returns (bool) {
        return keccak256(bytes(vote)) == keccak256("silent");
    }

    function _parse(string memory vote) internal pure returns (IVerificationCourt.Verdict, bytes32) {
        string[] memory parts = vm.split(vote, "/");
        bytes32 name = keccak256(bytes(parts[0]));
        bytes32 result = keccak256(bytes(parts[1]));
        if (name == keccak256("pass")) return (PASS, result);
        if (name == keccak256("fail")) return (FAIL, result);
        if (name == keccak256("invalid")) return (INVALID, result);
        revert("unknown vote");
    }
}
