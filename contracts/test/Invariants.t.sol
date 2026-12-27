// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { IAgenticCommerce } from "../src/interfaces/IAgenticCommerce.sol";
import { IVerificationCourt } from "../src/interfaces/IVerificationCourt.sol";
import { MarketHandler } from "./utils/MarketHandler.sol";
import { MarketTest } from "./utils/MarketTest.sol";

/// @notice PRD 11.2 on random sequences of actions. INV-7 and the second half of INV-8 need stake and appeals,
/// which belong to V1.
contract InvariantsTest is MarketTest {
    MarketHandler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new MarketHandler(usdc, commerce, court, hook, owner);
        targetContract(address(handler));
    }

    /// @dev Stronger than the PRD asks: the balance is exact, so nothing gets stuck either.
    function invariant_INV1_escrowHoldsEveryLockedBudget() public view {
        uint256 locked = 0;
        for (uint256 jobId = 1; jobId <= commerce.jobCount(); ++jobId) {
            IAgenticCommerce.Job memory job = commerce.getJob(jobId);
            if (_inEscrow(job.status)) locked += job.budget;
        }
        assertEq(usdc.balanceOf(address(commerce)), locked + commerce.accruedFees());
    }

    function invariant_INV2_everyJobSettlesExactlyOnceForItsBudget() public view {
        for (uint256 jobId = 1; jobId <= commerce.jobCount(); ++jobId) {
            IAgenticCommerce.Job memory job = commerce.getJob(jobId);
            bool shouldBeSettled = handler.wasFunded(jobId) && !_inEscrow(job.status);
            assertEq(handler.settlements(jobId), shouldBeSettled ? 1 : 0, "times");
            assertEq(handler.settled(jobId), shouldBeSettled ? job.budget : 0, "amount");
        }
    }

    function invariant_INV3_terminalStatusNeverChanges() public view {
        for (uint256 jobId = 1; jobId <= commerce.jobCount(); ++jobId) {
            uint8 status = uint8(commerce.getJob(jobId).status);
            bool terminal = status >= uint8(IAgenticCommerce.JobStatus.Completed);
            assertEq(handler.isTerminal(jobId), terminal, "recorded");
            if (terminal) assertEq(status, uint8(handler.terminalStatus(jobId)));
        }
    }

    function invariant_INV4_completedNeedsAFinalPass() public view {
        for (uint256 jobId = 1; jobId <= commerce.jobCount(); ++jobId) {
            if (commerce.getJob(jobId).status != IAgenticCommerce.JobStatus.Completed) continue;
            IVerificationCourt.Round memory round = court.roundOf(jobId);
            assertTrue(round.finalized);
            assertEq(uint8(round.verdict), uint8(PASS));
        }
    }

    /// @dev INV-5, INV-6 and INV-9 are checked at the moment an action happens. See MarketHandler.
    function invariant_INV5_INV6_INV9_noForbiddenActionSucceeds() public view {
        assertEq(handler.violations(), 0, handler.lastViolation());
    }

    function invariant_INV8_oneVotePerVerifier() public view {
        for (uint256 jobId = 1; jobId <= commerce.jobCount(); ++jobId) {
            uint256 commits = 0;
            uint256 reveals = 0;
            for (uint256 i = 0; i < verifiers.length; ++i) {
                uint256 committed = handler.commitsBy(jobId, verifiers[i]);
                uint256 revealed = handler.revealsBy(jobId, verifiers[i]);
                assertLe(committed, 1);
                assertLe(revealed, committed);
                commits += committed;
                reveals += revealed;
            }
            assertEq(court.roundOf(jobId).commits, commits);
            assertEq(court.roundOf(jobId).reveals, reveals);
        }
    }

    function invariant_courtHoldsEveryFeeItOwes() public view {
        uint256 owed = 0;
        for (uint256 jobId = 1; jobId <= commerce.jobCount(); ++jobId) {
            owed += court.prepaidOf(jobId);
        }
        for (uint256 i = 0; i < verifiers.length; ++i) {
            owed += court.creditOf(verifiers[i]);
        }
        assertEq(usdc.balanceOf(address(court)), owed);
    }

    /// @dev Random runs prove nothing if the handler never gets anywhere. This walks it to every ending.
    function test_handlerReachesEveryOutcome() public {
        // Job 1 passes, job 2 fails, job 3 gets no quorum.
        uint256[3][3] memory votes = [[uint256(0), 0, 0], [uint256(5), 5, 5], [uint256(0), 5, 8]];
        for (uint256 i = 0; i < 3; ++i) {
            _fundThroughHandler(i);
            handler.submit(i, PATCH_HASH);
            for (uint256 v = 0; v < 3; ++v) {
                handler.commit(i, v, votes[i][v]);
                handler.commit(i, v, votes[i][v]);
            }
            for (uint256 v = 0; v < 3; ++v) {
                handler.reveal(i, v);
            }
            handler.finalize(i);
        }
        _fundThroughHandler(3);
        vm.warp(hook.submitDeadline(commerce.getJob(4).expiredAt) + 1);
        handler.submit(3, PATCH_HASH);
        handler.rejectNoSubmission(3);
        handler.fundJobWithBrokenHook(0, 5 * ONE);
        handler.claimRefund(5);
        vm.warp(block.timestamp + 6 hours);
        handler.claimRefund(5);
        handler.withdraw(0);
        handler.withdrawFees();

        string[8] memory reached = [
            "finalizePass",
            "finalizeRefund",
            "finalizeInconclusive",
            "refusedCommit",
            "lateSubmit",
            "rejectNoSubmission",
            "brokenHook",
            "claimRefund"
        ];
        for (uint256 i = 0; i < reached.length; ++i) {
            assertEq(handler.count(bytes32(bytes(reached[i]))) > 0, true, reached[i]);
        }
        invariant_INV1_escrowHoldsEveryLockedBudget();
        invariant_INV2_everyJobSettlesExactlyOnceForItsBudget();
        invariant_INV3_terminalStatusNeverChanges();
        invariant_INV4_completedNeedsAFinalPass();
        invariant_INV5_INV6_INV9_noForbiddenActionSucceeds();
        invariant_INV8_oneVotePerVerifier();
        invariant_courtHoldsEveryFeeItOwes();
    }

    function _fundThroughHandler(uint256 index) internal {
        handler.createJob(index, 20 hours);
        handler.award(index, index, BUDGET);
        handler.prepay(index);
        handler.fund(index);
        _assertStatus(index + 1, IAgenticCommerce.JobStatus.Funded);
    }

    function _inEscrow(IAgenticCommerce.JobStatus status) internal pure returns (bool) {
        return status == IAgenticCommerce.JobStatus.Funded || status == IAgenticCommerce.JobStatus.Submitted;
    }
}
