// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { IERC165 } from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

import { IACPHook } from "../src/interfaces/IACPHook.sol";
import { IAgenticCommerce } from "../src/interfaces/IAgenticCommerce.sol";
import { IVerificationCourt } from "../src/interfaces/IVerificationCourt.sol";
import { MarketHook } from "../src/MarketHook.sol";
import { MarketTest } from "./utils/MarketTest.sol";

contract MarketHookTest is MarketTest {
    // ---------------------------------------------------------------- Offers

    function test_PNW3_acceptedOfferFixesProviderAndPrice() public {
        uint256 jobId = _openJob();
        bytes memory acceptance = _signed(_offer(jobId, BUDGET), provider.key);
        vm.expectEmit(address(hook));
        emit MarketHook.OfferAccepted(jobId, provider.addr, BUDGET, WORK_SECONDS);
        vm.prank(client);
        commerce.setProvider(jobId, provider.addr, acceptance);

        assertEq(commerce.getJob(jobId).provider, provider.addr);
        assertEq(hook.termsOf(jobId).price, BUDGET);

        bytes memory differs =
            abi.encodeWithSelector(MarketHook.BudgetDiffersFromOffer.selector, BUDGET + 1, BUDGET);
        vm.prank(client);
        vm.expectRevert(differs);
        commerce.setBudget(jobId, BUDGET + 1, "");
        vm.prank(provider.addr);
        vm.expectRevert(differs);
        commerce.setBudget(jobId, BUDGET + 1, "");
        vm.prank(client);
        commerce.setBudget(jobId, BUDGET, "");
        assertEq(commerce.getJob(jobId).budget, BUDGET);
    }

    function test_PNW2_expiredOfferIsRejected() public {
        uint256 jobId = _openJob();
        MarketHook.Offer memory offer = _offer(jobId, BUDGET);
        offer.expiresAt = block.timestamp + 1 hours;
        bytes memory acceptance = _signed(offer, provider.key);
        vm.warp(offer.expiresAt + 1);
        _expectOfferRejected(jobId, provider.addr, acceptance, MarketHook.OfferExpired.selector);
    }

    function test_PNW2_changedOfferIsRejected() public {
        uint256 jobId = _openJob();
        MarketHook.Offer memory offer = _offer(jobId, BUDGET);
        (, bytes memory signature) = abi.decode(_signed(offer, provider.key), (MarketHook.Offer, bytes));

        offer.price = BUDGET - 1;
        _expectOfferRejected(
            jobId, provider.addr, abi.encode(offer, signature), MarketHook.InvalidOfferSignature.selector
        );
        offer.price = BUDGET;
        offer.workSeconds = WORK_SECONDS - 1;
        _expectOfferRejected(
            jobId, provider.addr, abi.encode(offer, signature), MarketHook.InvalidOfferSignature.selector
        );
    }

    function test_PNW2_offerFromAnotherChainIsRejected() public {
        uint256 jobId = _openJob();
        MarketHook.Offer memory offer = _offer(jobId, BUDGET);
        uint256 thisChain = block.chainid;
        vm.chainId(1);
        bytes memory acceptance = _signed(offer, provider.key);
        vm.chainId(thisChain);
        _expectOfferRejected(jobId, provider.addr, acceptance, MarketHook.InvalidOfferSignature.selector);
    }

    function test_PNW2_offerMustMatchJobSpecProviderAndSigner() public {
        uint256 jobId = _openJob();
        MarketHook.Offer memory offer = _offer(jobId + 1, BUDGET);
        _expectOfferRejected(
            jobId, provider.addr, _signed(offer, provider.key), MarketHook.OfferForAnotherJob.selector
        );

        offer = _offer(jobId, BUDGET);
        offer.specHash = keccak256("another task");
        _expectOfferRejected(
            jobId, provider.addr, _signed(offer, provider.key), MarketHook.OfferForAnotherSpec.selector
        );

        offer = _offer(jobId, BUDGET);
        _expectOfferRejected(
            jobId, stranger, _signed(offer, provider.key), MarketHook.OfferForAnotherProvider.selector
        );
        _expectOfferRejected(
            jobId,
            provider.addr,
            _signed(offer, makeAccount("impostor").key),
            MarketHook.InvalidOfferSignature.selector
        );
    }

    function test_offerNeedsPriceInRangeAndWorkTime() public {
        uint256 jobId = _openJob();
        MarketHook.Offer memory offer = _offer(jobId, 0);
        _expectOfferRejected(
            jobId, provider.addr, _signed(offer, provider.key), MarketHook.OfferPriceOutOfRange.selector
        );
        offer = _offer(jobId, MAX_BUDGET + 1);
        _expectOfferRejected(
            jobId, provider.addr, _signed(offer, provider.key), MarketHook.OfferPriceOutOfRange.selector
        );
        offer = _offer(jobId, BUDGET);
        offer.workSeconds = 0;
        _expectOfferRejected(
            jobId, provider.addr, _signed(offer, provider.key), MarketHook.OfferWithoutWorkTime.selector
        );
        offer.workSeconds = uint256(type(uint64).max) + 1;
        _expectOfferRejected(
            jobId, provider.addr, _signed(offer, provider.key), MarketHook.OfferWithoutWorkTime.selector
        );
    }

    function test_TGS4_hookRejectsJobWithAnotherEvaluator() public {
        vm.prank(client);
        uint256 jobId =
            commerce.createJob(address(0), stranger, _defaultExpiry(), _specDescription(), address(hook));
        _expectOfferRejected(
            jobId,
            provider.addr,
            _signed(_offer(jobId, BUDGET), provider.key),
            MarketHook.EvaluatorIsNotCourt.selector
        );
    }

    // --------------------------------------------------------------- Funding

    function test_DNA2_fundingNeedsPrepaidVerification() public {
        uint256 jobId = _awardedJob(BUDGET);
        vm.startPrank(client);
        vm.expectRevert(MarketHook.VerificationNotPrepaid.selector);
        commerce.fund(jobId, BUDGET, "");
        court.prepay(jobId);
        commerce.fund(jobId, BUDGET, "");
        vm.stopPrank();
        _assertStatus(jobId, IAgenticCommerce.JobStatus.Funded);
    }

    function test_jobWithPresetProviderHasNoOfferAndCannotBeFunded() public {
        vm.startPrank(client);
        uint256 jobId = commerce.createJob(
            provider.addr, address(court), _defaultExpiry(), _specDescription(), address(hook)
        );
        vm.expectRevert(MarketHook.NoAcceptedOffer.selector);
        commerce.setBudget(jobId, BUDGET, "");
        court.prepay(jobId);
        vm.stopPrank();
        vm.prank(address(commerce));
        vm.expectRevert(MarketHook.NoAcceptedOffer.selector);
        hook.beforeAction(jobId, IAgenticCommerce.fund.selector, "");
    }

    function test_fundingNeedsTheWorkTimeTheProviderSignedFor() public {
        uint256 jobId = _awardedJob(BUDGET);
        vm.prank(client);
        court.prepay(jobId);
        uint256 latest = hook.submitDeadline(commerce.getJob(jobId).expiredAt) - WORK_SECONDS;

        vm.warp(latest + 1);
        vm.prank(client);
        vm.expectRevert(MarketHook.NotEnoughTimeToWork.selector);
        commerce.fund(jobId, BUDGET, "");
        vm.warp(latest);
        vm.prank(client);
        commerce.fund(jobId, BUDGET, "");
    }

    // ------------------------------------------------------------ Submission

    function test_INV6_noSubmissionAfterSubmitDeadline() public {
        uint256 jobId = _fundedJob();
        uint256 deadline = hook.submitDeadline(commerce.getJob(jobId).expiredAt);
        vm.warp(deadline + 1);
        vm.prank(provider.addr);
        vm.expectRevert(MarketHook.SubmissionClosed.selector);
        commerce.submit(jobId, PATCH_HASH, "");

        vm.warp(deadline);
        _submit(jobId);
        IVerificationCourt.Round memory round = court.roundOf(jobId);
        assertEq(round.deliverable, PATCH_HASH);
        assertLt(round.revealDeadline, commerce.getJob(jobId).expiredAt, "round must end before expiry");
    }

    // ---------------------------------------------------------------- Wiring

    function test_onlyCommerceCallsTheHook() public {
        vm.expectRevert(MarketHook.OnlyCommerce.selector);
        hook.beforeAction(1, IAgenticCommerce.submit.selector, "");
        vm.expectRevert(MarketHook.OnlyCommerce.selector);
        hook.afterAction(1, IAgenticCommerce.submit.selector, abi.encode(PATCH_HASH, ""));
    }

    function test_constructorRejectsWindowThatCannotFitARound() public {
        vm.expectRevert(MarketHook.SettlementWindowTooShort.selector);
        new MarketHook(commerce, court, COMMIT_DURATION + REVEAL_DURATION, MAX_BUDGET);
        vm.expectRevert(MarketHook.ZeroAddress.selector);
        new MarketHook(IAgenticCommerce(address(0)), court, SETTLEMENT_WINDOW, MAX_BUDGET);
        vm.expectRevert(MarketHook.ZeroAddress.selector);
        new MarketHook(commerce, IVerificationCourt(address(0)), SETTLEMENT_WINDOW, MAX_BUDGET);
    }

    function test_interfaceIdAndEarlyExpiry() public view {
        assertTrue(hook.supportsInterface(type(IACPHook).interfaceId));
        assertTrue(hook.supportsInterface(type(IERC165).interfaceId));
        assertFalse(hook.supportsInterface(0xffffffff));
        assertEq(hook.submitDeadline(SETTLEMENT_WINDOW), 0);
        assertEq(hook.submitDeadline(SETTLEMENT_WINDOW + 7), 7);
    }

    function _expectOfferRejected(uint256 jobId, address provider_, bytes memory acceptance, bytes4 reason)
        internal
    {
        vm.prank(client);
        vm.expectRevert(reason);
        commerce.setProvider(jobId, provider_, acceptance);
        assertEq(commerce.getJob(jobId).provider, address(0));
    }
}
