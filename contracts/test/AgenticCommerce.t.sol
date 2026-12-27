// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";
import { Test } from "forge-std/Test.sol";

import { TestUSDC } from "../script/local/TestUSDC.sol";
import { AgenticCommerce } from "../src/AgenticCommerce.sol";
import { IAgenticCommerce } from "../src/interfaces/IAgenticCommerce.sol";
import { RecordingHook } from "./utils/RecordingHook.sol";

/// @notice The escrow on its own, checked against the text of ERC-8183.
contract AgenticCommerceTest is Test {
    uint256 internal constant ONE = 1e6;
    uint256 internal constant BUDGET = 50 * ONE;

    TestUSDC internal usdc;
    AgenticCommerce internal commerce;
    RecordingHook internal hook;

    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal client = makeAddr("client");
    address internal provider = makeAddr("provider");
    address internal evaluator = makeAddr("evaluator");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        vm.warp(1_800_000_000);
        usdc = new TestUSDC();
        commerce = new AgenticCommerce(usdc, treasury, 200, owner);
        hook = new RecordingHook();
        usdc.mint(client, 1_000 * ONE);
        vm.prank(client);
        usdc.approve(address(commerce), type(uint256).max);
    }

    // ------------------------------------------------------------- createJob

    function test_ERC8183_createJobStoresTermsAndEmits() public {
        uint256 expiry = block.timestamp + 1 days;
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.JobCreated(1, client, provider, evaluator, expiry);
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.JobDescribed(1, address(hook), "0xabc");
        vm.prank(client);
        uint256 jobId = commerce.createJob(provider, evaluator, expiry, "0xabc", address(hook));

        IAgenticCommerce.Job memory job = commerce.getJob(jobId);
        assertEq(jobId, 1);
        assertEq(commerce.jobCount(), 1);
        assertEq(job.client, client);
        assertEq(job.provider, provider);
        assertEq(job.evaluator, evaluator);
        assertEq(job.hook, address(hook));
        assertEq(job.expiredAt, expiry);
        assertEq(job.budget, 0);
        assertEq(uint8(job.status), uint8(IAgenticCommerce.JobStatus.Open));
        assertEq(commerce.descriptionOf(jobId), "0xabc");
    }

    function test_ERC8183_createJobRejectsZeroEvaluatorAndPastExpiry() public {
        vm.expectRevert(IAgenticCommerce.ZeroAddress.selector);
        commerce.createJob(provider, address(0), block.timestamp + 1, "", address(0));
        vm.expectRevert(IAgenticCommerce.ExpiryNotInFuture.selector);
        commerce.createJob(provider, evaluator, block.timestamp, "", address(0));
    }

    function test_constructorRejectsBadConfiguration() public {
        vm.expectRevert(IAgenticCommerce.ZeroAddress.selector);
        new AgenticCommerce(IERC20(address(0)), treasury, 200, owner);
        vm.expectRevert(IAgenticCommerce.ZeroAddress.selector);
        new AgenticCommerce(usdc, address(0), 200, owner);
        vm.expectRevert(IAgenticCommerce.FeeTooHigh.selector);
        new AgenticCommerce(usdc, treasury, 10_001, owner);
    }

    // ----------------------------------------------------------- setProvider

    function test_ERC8183_setProviderOnceByClientWhileOpen() public {
        uint256 jobId = _open(address(0), address(0));
        vm.prank(stranger);
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.setProvider(jobId, provider, "");

        vm.startPrank(client);
        vm.expectRevert(IAgenticCommerce.ZeroAddress.selector);
        commerce.setProvider(jobId, address(0), "");
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.ProviderSet(jobId, provider);
        commerce.setProvider(jobId, provider, "");
        vm.expectRevert(IAgenticCommerce.ProviderAlreadySet.selector);
        commerce.setProvider(jobId, stranger, "");
        commerce.reject(jobId, 0, "");
        vm.expectRevert(_wrongStatus(IAgenticCommerce.JobStatus.Rejected));
        commerce.setProvider(jobId, provider, "");
        vm.stopPrank();
    }

    function test_unknownJobCannotBeTouched() public {
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.setProvider(99, provider, "");
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.setBudget(99, 1, "");
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.fund(99, 0, "");
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.submit(99, 0, "");
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.complete(99, 0, "");
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.reject(99, 0, "");
        vm.expectRevert(_wrongStatus(IAgenticCommerce.JobStatus.Open));
        commerce.claimRefund(99);
    }

    // ------------------------------------------------------ setBudget & fund

    function test_ERC8183_clientOrProviderSetsBudget() public {
        uint256 jobId = _open(provider, address(0));
        vm.prank(stranger);
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.setBudget(jobId, BUDGET, "");

        vm.prank(provider);
        commerce.setBudget(jobId, 2 * BUDGET, "");
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.BudgetSet(jobId, BUDGET);
        vm.prank(client);
        commerce.setBudget(jobId, BUDGET, "");
        assertEq(commerce.getJob(jobId).budget, BUDGET);
    }

    function test_PNW3_fundRevertsWhenBudgetChangedAfterClientSawIt() public {
        uint256 jobId = _open(provider, address(0));
        vm.prank(client);
        commerce.setBudget(jobId, BUDGET, "");
        // The provider raises the price just before the client's transaction lands.
        vm.prank(provider);
        commerce.setBudget(jobId, 2 * BUDGET, "");

        vm.prank(client);
        vm.expectRevert(abi.encodeWithSelector(IAgenticCommerce.BudgetMismatch.selector, 2 * BUDGET, BUDGET));
        commerce.fund(jobId, BUDGET, "");
        assertEq(usdc.balanceOf(address(commerce)), 0);
    }

    function test_ERC8183_fundRequiresProviderBudgetClientAndTime() public {
        uint256 jobId = _open(address(0), address(0));
        vm.startPrank(client);
        vm.expectRevert(IAgenticCommerce.ProviderNotSet.selector);
        commerce.fund(jobId, 0, "");
        commerce.setProvider(jobId, provider, "");
        vm.expectRevert(IAgenticCommerce.ZeroBudget.selector);
        commerce.fund(jobId, 0, "");
        commerce.setBudget(jobId, BUDGET, "");
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.fund(jobId, BUDGET, "");

        vm.warp(commerce.getJob(jobId).expiredAt);
        vm.prank(client);
        vm.expectRevert(IAgenticCommerce.AlreadyExpired.selector);
        commerce.fund(jobId, BUDGET, "");
    }

    function test_DNA1_fundLocksBudgetOnce() public {
        uint256 jobId = _funded(address(0));
        assertEq(usdc.balanceOf(address(commerce)), BUDGET);
        _assertStatus(jobId, IAgenticCommerce.JobStatus.Funded);

        vm.startPrank(client);
        vm.expectRevert(_wrongStatus(IAgenticCommerce.JobStatus.Funded));
        commerce.fund(jobId, BUDGET, "");
        vm.expectRevert(_wrongStatus(IAgenticCommerce.JobStatus.Funded));
        commerce.setBudget(jobId, 1, "");
        vm.stopPrank();
    }

    // ---------------------------------------------- submit, complete, reject

    function test_ERC8183_onlyProviderSubmitsAndOnlyWhenFunded() public {
        uint256 jobId = _open(provider, address(0));
        vm.prank(provider);
        vm.expectRevert(_wrongStatus(IAgenticCommerce.JobStatus.Open));
        commerce.submit(jobId, "work", "");

        jobId = _funded(address(0));
        vm.prank(client);
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.submit(jobId, "work", "");
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.JobSubmitted(jobId, provider, "work");
        vm.prank(provider);
        commerce.submit(jobId, "work", "");
        _assertStatus(jobId, IAgenticCommerce.JobStatus.Submitted);
    }

    function test_ERC8183_completePaysProviderAndKeepsFeeApart() public {
        uint256 jobId = _submitted(address(0));
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.JobCompleted(jobId, evaluator, "why");
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.PaymentReleased(jobId, provider, 49 * ONE);
        vm.prank(evaluator);
        commerce.complete(jobId, "why", "");

        assertEq(usdc.balanceOf(provider), 49 * ONE);
        assertEq(commerce.accruedFees(), ONE);
        _assertStatus(jobId, IAgenticCommerce.JobStatus.Completed);

        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.PlatformFeesWithdrawn(treasury, ONE);
        commerce.withdrawFees();
        assertEq(usdc.balanceOf(treasury), ONE);
        assertEq(usdc.balanceOf(address(commerce)), 0);
        vm.expectRevert(IAgenticCommerce.NothingToWithdraw.selector);
        commerce.withdrawFees();
    }

    function test_ERC8183_completeOnlyByEvaluatorAfterSubmission() public {
        uint256 jobId = _funded(address(0));
        vm.prank(evaluator);
        vm.expectRevert(_wrongStatus(IAgenticCommerce.JobStatus.Funded));
        commerce.complete(jobId, 0, "");
        vm.prank(provider);
        commerce.submit(jobId, "work", "");
        address[3] memory others = [client, provider, stranger];
        for (uint256 i = 0; i < others.length; ++i) {
            vm.prank(others[i]);
            vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
            commerce.complete(jobId, 0, "");
        }
    }

    function test_ERC8183_clientRejectsOnlyWhileOpen() public {
        uint256 open = _open(provider, address(0));
        vm.prank(evaluator);
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.reject(open, 0, "");
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.JobRejected(open, client, "changed my mind");
        vm.prank(client);
        commerce.reject(open, "changed my mind", "");
        _assertStatus(open, IAgenticCommerce.JobStatus.Rejected);

        uint256 funded = _funded(address(0));
        vm.prank(client);
        vm.expectRevert(IAgenticCommerce.Unauthorized.selector);
        commerce.reject(funded, 0, "");
    }

    function test_ERC8183_evaluatorRejectRefundsFromFundedAndSubmitted() public {
        uint256 start = usdc.balanceOf(client);
        uint256 funded = _funded(address(0));
        uint256 submitted = _submitted(address(0));
        assertEq(usdc.balanceOf(client), start - 2 * BUDGET);

        vm.startPrank(evaluator);
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.Refunded(funded, client, BUDGET);
        commerce.reject(funded, "late", "");
        commerce.reject(submitted, "tests failed", "");
        vm.expectRevert(_wrongStatus(IAgenticCommerce.JobStatus.Rejected));
        commerce.reject(submitted, 0, "");
        vm.stopPrank();
        assertEq(usdc.balanceOf(client), start);
        assertEq(commerce.accruedFees(), 0);
    }

    // ----------------------------------------------------------- claimRefund

    function test_DNA4_anyoneCanRefundAfterExpiry() public {
        uint256 start = usdc.balanceOf(client);
        uint256 funded = _funded(address(0));
        uint256 submitted = _submitted(address(0));
        vm.expectRevert(IAgenticCommerce.NotExpiredYet.selector);
        commerce.claimRefund(funded);

        vm.warp(commerce.getJob(submitted).expiredAt);
        vm.startPrank(stranger);
        vm.expectEmit(address(commerce));
        emit IAgenticCommerce.JobExpired(funded);
        commerce.claimRefund(funded);
        commerce.claimRefund(submitted);
        vm.expectRevert(_wrongStatus(IAgenticCommerce.JobStatus.Expired));
        commerce.claimRefund(funded);
        vm.stopPrank();
        assertEq(usdc.balanceOf(client), start);
    }

    function test_INV5_failingHookCannotBlockRefund() public {
        uint256 start = usdc.balanceOf(client);
        uint256 jobId = _submitted(address(hook));
        uint256 callsBefore = hook.callCount();
        hook.setFailure(true, true);
        vm.warp(commerce.getJob(jobId).expiredAt);
        commerce.claimRefund(jobId);
        assertEq(usdc.balanceOf(client), start);
        assertEq(hook.callCount(), callsBefore, "claimRefund must not call the hook");
    }

    // ----------------------------------------------------------------- Hooks

    function test_ERC8183_hookDataEncodingPerFunction() public {
        uint256 jobId = _open(address(0), address(hook));
        assertEq(hook.callCount(), 0, "createJob is not hookable");
        bytes memory extra = hex"c0ffee";

        vm.startPrank(client);
        commerce.setProvider(jobId, provider, extra);
        _assertHookCalls(jobId, IAgenticCommerce.setProvider.selector, abi.encode(provider, extra));
        commerce.setBudget(jobId, BUDGET, extra);
        _assertHookCalls(jobId, IAgenticCommerce.setBudget.selector, abi.encode(BUDGET, extra));
        commerce.fund(jobId, BUDGET, extra);
        _assertHookCalls(jobId, IAgenticCommerce.fund.selector, extra);
        vm.stopPrank();

        vm.prank(provider);
        commerce.submit(jobId, "work", extra);
        _assertHookCalls(jobId, IAgenticCommerce.submit.selector, abi.encode(bytes32("work"), extra));
        vm.prank(evaluator);
        commerce.complete(jobId, "ok", extra);
        _assertHookCalls(jobId, IAgenticCommerce.complete.selector, abi.encode(bytes32("ok"), extra));

        uint256 rejected = _submitted(address(hook));
        vm.prank(evaluator);
        commerce.reject(rejected, "no", extra);
        _assertHookCalls(rejected, IAgenticCommerce.reject.selector, abi.encode(bytes32("no"), extra));
    }

    function test_ERC8183_failingHookRollsBackTheWholeAction() public {
        uint256 jobId = _open(provider, address(hook));
        vm.prank(client);
        commerce.setBudget(jobId, BUDGET, "");
        uint256 start = usdc.balanceOf(client);

        hook.setFailure(true, false);
        vm.prank(client);
        vm.expectRevert(RecordingHook.HookFailed.selector);
        commerce.fund(jobId, BUDGET, "");
        hook.setFailure(false, true);
        vm.prank(client);
        vm.expectRevert(RecordingHook.HookFailed.selector);
        commerce.fund(jobId, BUDGET, "");

        assertEq(usdc.balanceOf(client), start);
        _assertStatus(jobId, IAgenticCommerce.JobStatus.Open);
    }

    // ----------------------------------------------------------------- Pause

    function test_OPS3_pauseStopsNewJobsButNotRunningOnes() public {
        uint256 waiting = _open(provider, address(0));
        vm.prank(client);
        commerce.setBudget(waiting, BUDGET, "");
        uint256 funded = _funded(address(0));
        uint256 submitted = _submitted(address(0));
        uint256 failing = _submitted(address(0));

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        commerce.pause();
        vm.prank(owner);
        commerce.pause();

        vm.startPrank(client);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        commerce.createJob(provider, evaluator, block.timestamp + 1 days, "", address(0));
        vm.expectRevert(Pausable.EnforcedPause.selector);
        commerce.fund(waiting, BUDGET, "");
        commerce.reject(waiting, 0, "");
        vm.stopPrank();

        vm.startPrank(evaluator);
        commerce.complete(submitted, 0, "");
        commerce.reject(failing, 0, "");
        vm.stopPrank();
        vm.prank(provider);
        commerce.submit(funded, "work", "");
        vm.warp(commerce.getJob(funded).expiredAt);
        commerce.claimRefund(funded);
        commerce.withdrawFees();
        assertEq(usdc.balanceOf(address(commerce)), 0);

        vm.prank(owner);
        commerce.unpause();
        _open(provider, address(0));
    }

    // ------------------------------------------------------------------ Fuzz

    function testFuzz_INV2_payoutPlusFeeEqualsBudget(uint96 budget, uint16 feeBps) public {
        budget = uint96(bound(budget, 1, type(uint96).max));
        feeBps = uint16(bound(feeBps, 0, 10_000));
        commerce = new AgenticCommerce(usdc, treasury, feeBps, owner);
        usdc.mint(client, budget);
        vm.prank(client);
        usdc.approve(address(commerce), type(uint256).max);

        uint256 jobId = _open(provider, address(0));
        vm.startPrank(client);
        commerce.setBudget(jobId, budget, "");
        commerce.fund(jobId, budget, "");
        vm.stopPrank();
        vm.prank(provider);
        commerce.submit(jobId, "work", "");
        vm.prank(evaluator);
        commerce.complete(jobId, 0, "");

        assertEq(usdc.balanceOf(provider) + commerce.accruedFees(), budget);
        assertEq(usdc.balanceOf(address(commerce)), commerce.accruedFees());
    }

    // --------------------------------------------------------------- Helpers

    function _open(address provider_, address hook_) internal returns (uint256) {
        vm.prank(client);
        return commerce.createJob(provider_, evaluator, block.timestamp + 1 days, "0xabc", hook_);
    }

    function _funded(address hook_) internal returns (uint256 jobId) {
        jobId = _open(provider, hook_);
        vm.startPrank(client);
        commerce.setBudget(jobId, BUDGET, "");
        commerce.fund(jobId, BUDGET, "");
        vm.stopPrank();
    }

    function _submitted(address hook_) internal returns (uint256 jobId) {
        jobId = _funded(hook_);
        vm.prank(provider);
        commerce.submit(jobId, "work", "");
    }

    function _wrongStatus(IAgenticCommerce.JobStatus status) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(IAgenticCommerce.WrongStatus.selector, status);
    }

    function _assertStatus(uint256 jobId, IAgenticCommerce.JobStatus expected) internal view {
        assertEq(uint8(commerce.getJob(jobId).status), uint8(expected));
    }

    /// @dev The last two callbacks must be the before and after call of one action.
    function _assertHookCalls(uint256 jobId, bytes4 selector, bytes memory data) internal view {
        uint256 count = hook.callCount();
        for (uint256 i = 0; i < 2; ++i) {
            (bool before, uint256 id, bytes4 sel, bytes memory got) = hook.calls(count - 2 + i);
            assertEq(before, i == 0, "order");
            assertEq(id, jobId, "job id");
            assertEq(sel, selector, "selector");
            assertEq(got, data, "data");
        }
    }
}
