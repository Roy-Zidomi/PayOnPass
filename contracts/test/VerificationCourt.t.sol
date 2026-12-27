// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { AgenticCommerce } from "../src/AgenticCommerce.sol";
import { IAgenticCommerce } from "../src/interfaces/IAgenticCommerce.sol";
import { IVerificationCourt } from "../src/interfaces/IVerificationCourt.sol";
import { MarketHook } from "../src/MarketHook.sol";
import { VerificationCourt } from "../src/VerificationCourt.sol";
import { MarketTest } from "./utils/MarketTest.sol";

contract VerificationCourtTest is MarketTest {
    // --------------------------------------------------------------- Prepay

    function test_DNA2_prepayTakesEveryVerifierFeeApartFromBudget() public {
        uint256 jobId = _awardedJob(BUDGET);
        uint256 start = usdc.balanceOf(client);
        vm.expectEmit(address(court));
        emit IVerificationCourt.VerificationPrepaid(jobId, client, 3 * FEE_PER_VOTE);
        vm.prank(client);
        court.prepay(jobId);
        assertEq(start - usdc.balanceOf(client), 3 * FEE_PER_VOTE);
        assertEq(usdc.balanceOf(address(court)), 3 * FEE_PER_VOTE);
        assertEq(usdc.balanceOf(address(commerce)), 0);

        vm.prank(client);
        vm.expectRevert(IVerificationCourt.AlreadyPrepaid.selector);
        court.prepay(jobId);
    }

    function test_prepayOnlyByClientWhileOpen() public {
        uint256 jobId = _awardedJob(BUDGET);
        vm.prank(stranger);
        vm.expectRevert(IVerificationCourt.Unauthorized.selector);
        court.prepay(jobId);
        vm.startPrank(client);
        commerce.reject(jobId, 0, "");
        vm.expectRevert(IVerificationCourt.WrongJobStatus.selector);
        court.prepay(jobId);
        vm.stopPrank();
    }

    function test_TGS4_courtRefusesJobsWithAnotherEvaluatorOrHook() public {
        vm.startPrank(client);
        uint256 otherEvaluator =
            commerce.createJob(address(0), stranger, _defaultExpiry(), _specDescription(), address(hook));
        uint256 otherHook = commerce.createJob(
            address(0), address(court), _defaultExpiry(), _specDescription(), address(0)
        );
        vm.expectRevert(IVerificationCourt.NotMarketJob.selector);
        court.prepay(otherEvaluator);
        vm.expectRevert(IVerificationCourt.NotMarketJob.selector);
        court.prepay(otherHook);
        vm.stopPrank();
        vm.expectRevert(IVerificationCourt.NotMarketJob.selector);
        court.rejectNoSubmission(otherHook);
        vm.expectRevert(IVerificationCourt.NotMarketJob.selector);
        court.rejectNoSubmission(404);
    }

    // --------------------------------------------------------------- Cancel

    function test_TGS5_cancelledJobCannotAcceptAnOffer() public {
        uint256 jobId = _openJob();
        bytes memory acceptance = _signed(_offer(jobId, BUDGET), provider.key);
        vm.startPrank(client);
        commerce.reject(jobId, 0, "");
        vm.expectRevert(
            abi.encodeWithSelector(IAgenticCommerce.WrongStatus.selector, IAgenticCommerce.JobStatus.Rejected)
        );
        commerce.setProvider(jobId, provider.addr, acceptance);
        vm.stopPrank();
    }

    function test_TGS5_cancelAfterPrepayReturnsTheFee() public {
        uint256 start = usdc.balanceOf(client);
        uint256 jobId = _awardedJob(BUDGET);
        vm.prank(client);
        court.prepay(jobId);
        vm.expectRevert(IVerificationCourt.WrongJobStatus.selector);
        court.reclaimPrepaid(jobId);

        vm.prank(client);
        commerce.reject(jobId, 0, "");
        vm.prank(stranger);
        court.reclaimPrepaid(jobId);
        assertEq(usdc.balanceOf(client), start);
        vm.expectRevert(IVerificationCourt.NothingToReclaim.selector);
        court.reclaimPrepaid(jobId);
    }

    // ----------------------------------------------------- Commit and reveal

    function test_VRF2_copiedCommitmentCannotBeRevealed() public {
        uint256 jobId = _submittedJob();
        address honest = verifiers[0];
        address copycat = verifiers[1];
        bytes32 salt = _salt(honest);
        bytes32 commitment = court.commitmentOf(jobId, honest, PASS, RESULT, salt);

        vm.prank(honest);
        court.commit(jobId, commitment);
        vm.prank(copycat);
        court.commit(jobId, commitment);
        _commit(jobId, verifiers[2], PASS, RESULT);

        vm.prank(honest);
        court.reveal(jobId, PASS, RESULT, salt);
        // The copycat now knows verdict, hash and salt, and still cannot open its vote.
        vm.prank(copycat);
        vm.expectRevert(IVerificationCourt.CommitmentMismatch.selector);
        court.reveal(jobId, PASS, RESULT, salt);
    }

    function test_VRF2_commitmentMatchesThePrdFormula() public view {
        bytes32 expected = keccak256(
            abi.encode(
                block.chainid,
                address(court),
                uint256(7),
                uint256(1),
                verifiers[0],
                uint8(2),
                RESULT,
                bytes32("salt")
            )
        );
        assertEq(court.commitmentOf(7, verifiers[0], FAIL, RESULT, "salt"), expected);
    }

    function test_VRF2_revealWaitsUntilEveryoneLockedOrTimeIsUp() public {
        uint256 jobId = _submittedJob();
        _commit(jobId, verifiers[0], PASS, RESULT);
        bytes32 salt = _salt(verifiers[0]);
        vm.prank(verifiers[0]);
        vm.expectRevert(IVerificationCourt.RevealNotOpen.selector);
        court.reveal(jobId, PASS, RESULT, salt);

        vm.warp(court.roundOf(jobId).commitDeadline + 1);
        _reveal(jobId, verifiers[0], PASS, RESULT);
        assertEq(uint8(court.voteOf(jobId, verifiers[0]).verdict), uint8(PASS));
    }

    function test_VRF3_lateVotesAreRejected() public {
        uint256 jobId = _submittedJob();
        _commit(jobId, verifiers[0], PASS, RESULT);
        _commit(jobId, verifiers[1], PASS, RESULT);

        IVerificationCourt.Round memory round = court.roundOf(jobId);
        vm.warp(round.commitDeadline + 1);
        vm.prank(verifiers[2]);
        vm.expectRevert(IVerificationCourt.CommitClosed.selector);
        court.commit(jobId, "late");

        _reveal(jobId, verifiers[0], PASS, RESULT);
        vm.warp(round.revealDeadline + 1);
        bytes32 salt = _salt(verifiers[1]);
        vm.prank(verifiers[1]);
        vm.expectRevert(IVerificationCourt.RevealClosed.selector);
        court.reveal(jobId, PASS, RESULT, salt);
    }

    function test_VRF3_phaseAdvancesEarlyWhenAllVotesAreIn() public {
        uint256 jobId = _submittedJob();
        vm.warp(block.timestamp + 5 minutes);
        _commit(jobId, verifiers[0], PASS, RESULT);
        _commit(jobId, verifiers[1], PASS, RESULT);
        vm.expectEmit(address(court));
        emit IVerificationCourt.RevealStarted(jobId, 1, block.timestamp + REVEAL_DURATION);
        _commit(jobId, verifiers[2], PASS, RESULT);
        assertEq(court.roundOf(jobId).revealDeadline, block.timestamp + REVEAL_DURATION);

        assertFalse(court.canFinalize(jobId));
        vm.expectRevert(IVerificationCourt.VotingStillOpen.selector);
        court.finalize(jobId);
        for (uint256 i = 0; i < 3; ++i) {
            _reveal(jobId, verifiers[i], PASS, RESULT);
        }
        assertTrue(court.canFinalize(jobId));
        court.finalize(jobId);
        _assertStatus(jobId, IAgenticCommerce.JobStatus.Completed);
    }

    function test_VRF3_twoOfThreeDecide() public {
        uint256 jobId = _submittedJob();
        _commit(jobId, verifiers[0], FAIL, OTHER_RESULT);
        _commit(jobId, verifiers[1], PASS, RESULT);
        _commit(jobId, verifiers[2], PASS, RESULT);
        _reveal(jobId, verifiers[0], FAIL, OTHER_RESULT);
        _reveal(jobId, verifiers[1], PASS, RESULT);
        _reveal(jobId, verifiers[2], PASS, RESULT);
        vm.expectEmit(address(court));
        emit IVerificationCourt.VerdictFinalized(jobId, 1, PASS, RESULT, 2);
        court.finalize(jobId);
        assertEq(court.creditOf(verifiers[0]), 0, "minority vote is not paid");
        assertEq(court.creditOf(verifiers[1]), FEE_PER_VOTE);
        assertEq(court.creditOf(verifiers[2]), FEE_PER_VOTE);
    }

    function test_votingRules() public {
        uint256 unopened = _fundedJob();
        vm.prank(verifiers[0]);
        vm.expectRevert(IVerificationCourt.RoundNotOpen.selector);
        court.commit(unopened, "x");
        vm.expectRevert(IVerificationCourt.RoundNotOpen.selector);
        court.reveal(unopened, PASS, RESULT, 0);
        vm.expectRevert(IVerificationCourt.RoundNotOpen.selector);
        court.finalize(unopened);

        uint256 jobId = _submittedJob();
        vm.prank(stranger);
        vm.expectRevert(IVerificationCourt.NotOnPanel.selector);
        court.commit(jobId, "x");
        vm.startPrank(verifiers[0]);
        vm.expectRevert(IVerificationCourt.EmptyCommitment.selector);
        court.commit(jobId, 0);
        court.commit(jobId, "x");
        vm.expectRevert(IVerificationCourt.AlreadyCommitted.selector);
        court.commit(jobId, "y");
        vm.stopPrank();

        _commit(jobId, verifiers[1], PASS, RESULT);
        vm.warp(court.roundOf(jobId).commitDeadline + 1);
        vm.startPrank(verifiers[1]);
        vm.expectRevert(IVerificationCourt.InvalidVerdict.selector);
        court.reveal(jobId, IVerificationCourt.Verdict.None, RESULT, 0);
        vm.expectRevert(IVerificationCourt.InvalidVerdict.selector);
        court.reveal(jobId, IVerificationCourt.Verdict.Inconclusive, RESULT, 0);
        court.reveal(jobId, PASS, RESULT, _salt(verifiers[1]));
        vm.expectRevert(IVerificationCourt.AlreadyRevealed.selector);
        court.reveal(jobId, PASS, RESULT, 0);
        vm.stopPrank();
        // Never locked a vote, so there is nothing to open.
        vm.prank(verifiers[2]);
        vm.expectRevert(IVerificationCourt.CommitmentMismatch.selector);
        court.reveal(jobId, PASS, RESULT, 0);
    }

    function test_onlyTheHookOpensRounds() public {
        vm.expectRevert(IVerificationCourt.Unauthorized.selector);
        court.openRound(1, PATCH_HASH);
    }

    // ------------------------------------------------------------- Finality

    function test_DNA3_duplicateFinalizePaysOnce() public {
        uint256 jobId = _submittedJob();
        _voteAll(jobId, PASS, RESULT);
        court.finalize(jobId);
        uint256 paid = usdc.balanceOf(provider.addr);
        assertEq(paid, 49 * ONE);

        // The keeper resends the same transaction, then tries every other way to move the money.
        vm.expectRevert(IVerificationCourt.AlreadyFinalized.selector);
        court.finalize(jobId);
        vm.expectRevert(IVerificationCourt.WrongJobStatus.selector);
        court.rejectNoSubmission(jobId);
        vm.expectRevert(IVerificationCourt.WrongJobStatus.selector);
        court.reclaimPrepaid(jobId);
        vm.warp(commerce.getJob(jobId).expiredAt);
        vm.expectRevert(
            abi.encodeWithSelector(
                IAgenticCommerce.WrongStatus.selector, IAgenticCommerce.JobStatus.Completed
            )
        );
        commerce.claimRefund(jobId);
        assertEq(usdc.balanceOf(provider.addr), paid);
    }

    function test_noVotesAtAllIsInconclusive() public {
        uint256 start = usdc.balanceOf(client);
        uint256 jobId = _submittedJob();
        vm.warp(court.roundOf(jobId).commitDeadline + 1);
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.JobRejected(jobId, address(court), court.REASON_INCONCLUSIVE());
        court.finalize(jobId);
        assertEq(usdc.balanceOf(client), start, "full refund including the verification fee");
    }

    function test_rejectNoSubmissionOnlyAfterTheDeadline() public {
        uint256 start = usdc.balanceOf(client);
        uint256 jobId = _fundedJob();
        uint256 deadline = hook.submitDeadline(commerce.getJob(jobId).expiredAt);
        vm.warp(deadline);
        vm.expectRevert(IVerificationCourt.SubmissionStillOpen.selector);
        court.rejectNoSubmission(jobId);

        vm.warp(deadline + 1);
        vm.expectEmit(address(court));
        emit IVerificationCourt.NoSubmissionRejected(jobId);
        vm.prank(stranger);
        court.rejectNoSubmission(jobId);
        assertEq(usdc.balanceOf(client), start);
        _assertStatus(jobId, IAgenticCommerce.JobStatus.Rejected);
        vm.expectRevert(IVerificationCourt.WrongJobStatus.selector);
        court.rejectNoSubmission(jobId);
    }

    function test_DNA4_expiredJobsStillSettleTheVerificationFee() public {
        uint256 start = usdc.balanceOf(client);
        uint256 silent = _fundedJob();
        uint256 judged = _submittedJob();
        _voteAll(judged, PASS, RESULT);

        // Nobody finalizes in time. The refund goes through first.
        vm.warp(commerce.getJob(judged).expiredAt);
        commerce.claimRefund(silent);
        commerce.claimRefund(judged);
        court.reclaimPrepaid(silent);
        vm.expectRevert(IVerificationCourt.WrongJobStatus.selector);
        court.reclaimPrepaid(judged);

        court.finalize(judged);
        assertEq(usdc.balanceOf(client), start - 3 * FEE_PER_VOTE, "verifiers did the work and are paid");
        assertEq(usdc.balanceOf(provider.addr), 0, "escrow is already gone");
        _assertStatus(judged, IAgenticCommerce.JobStatus.Expired);
    }

    function test_blockedClientCannotStopAPayout() public {
        uint256 jobId = _submittedJob();
        _commit(jobId, verifiers[0], PASS, RESULT);
        _commit(jobId, verifiers[1], PASS, RESULT);
        _commit(jobId, verifiers[2], FAIL, OTHER_RESULT);
        _reveal(jobId, verifiers[0], PASS, RESULT);
        _reveal(jobId, verifiers[1], PASS, RESULT);
        _reveal(jobId, verifiers[2], FAIL, OTHER_RESULT);

        // USDC can block an address. Returning the unused fee to that address then fails.
        vm.mockCallRevert(
            address(usdc), abi.encodeWithSelector(usdc.transfer.selector, client, FEE_PER_VOTE), "blocked"
        );
        court.finalize(jobId);
        assertEq(usdc.balanceOf(provider.addr), 49 * ONE);
        assertEq(court.creditOf(client), FEE_PER_VOTE);

        vm.clearMockedCalls();
        uint256 before = usdc.balanceOf(client);
        vm.prank(client);
        court.withdraw();
        assertEq(usdc.balanceOf(client), before + FEE_PER_VOTE);
    }

    function test_INV9_verifierFeeIsTheSameForEveryVerdict() public {
        IVerificationCourt.Verdict[3] memory verdicts = [PASS, FAIL, INVALID];
        for (uint256 i = 0; i < verdicts.length; ++i) {
            uint256 jobId = _submittedJob();
            uint256 before = court.creditOf(verifiers[0]);
            _voteAll(jobId, verdicts[i], RESULT);
            court.finalize(jobId);
            assertEq(court.creditOf(verifiers[0]) - before, FEE_PER_VOTE);
        }
        vm.startPrank(verifiers[0]);
        court.withdraw();
        assertEq(usdc.balanceOf(verifiers[0]), 3 * FEE_PER_VOTE);
        vm.expectRevert(IVerificationCourt.NothingToWithdraw.selector);
        court.withdraw();
        vm.stopPrank();
    }

    // ------------------------------------------------------- Configuration

    function test_constructorRejectsBadPanelsAndQuorums() public {
        address[] memory empty = new address[](0);
        _expectBadCourt(empty, 1, 1, 1, IVerificationCourt.InvalidPanel.selector);
        _expectBadCourt(new address[](8), 5, 1, 1, IVerificationCourt.InvalidPanel.selector);
        address[] memory duplicate = new address[](3);
        (duplicate[0], duplicate[1], duplicate[2]) = (stranger, client, stranger);
        _expectBadCourt(duplicate, 2, 1, 1, IVerificationCourt.InvalidPanel.selector);
        _expectBadCourt(new address[](1), 1, 1, 1, IVerificationCourt.InvalidPanel.selector);
        _expectBadCourt(verifiers, 1, 1, 1, IVerificationCourt.InvalidQuorum.selector);
        _expectBadCourt(verifiers, 4, 1, 1, IVerificationCourt.InvalidQuorum.selector);
        _expectBadCourt(verifiers, 2, 0, 1, IVerificationCourt.InvalidDuration.selector);
        _expectBadCourt(verifiers, 2, 1, 0, IVerificationCourt.InvalidDuration.selector);
        _expectBadCourt(verifiers, 2, 30 days, 1, IVerificationCourt.InvalidDuration.selector);

        vm.expectRevert(IVerificationCourt.ZeroAddress.selector);
        new VerificationCourt(AgenticCommerce(address(0)), hook, verifiers, 2, 1, 1, 1);
        vm.expectRevert(IVerificationCourt.ZeroAddress.selector);
        new VerificationCourt(commerce, MarketHook(address(0)), verifiers, 2, 1, 1, 1);
    }

    function test_phase1PanelOfOneDecidesAlone() public {
        address[] memory single = new address[](1);
        single[0] = verifiers[0];
        _install(_deployMarket(_config(single, 1), address(this)));
        delete verifiers;
        verifiers.push(single[0]);
        assertEq(court.panel().length, 1);
        assertEq(court.verificationFee(), FEE_PER_VOTE);

        uint256 jobId = _submittedJob();
        _voteAll(jobId, PASS, RESULT);
        court.finalize(jobId);
        assertEq(usdc.balanceOf(provider.addr), 49 * ONE);
    }

    function _expectBadCourt(
        address[] memory panel,
        uint256 quorum,
        uint256 commitDuration,
        uint256 revealDuration,
        bytes4 reason
    ) internal {
        vm.expectRevert(reason);
        new VerificationCourt(commerce, hook, panel, quorum, commitDuration, revealDuration, 1);
    }
}
