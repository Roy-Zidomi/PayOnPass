// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { Strings } from "@openzeppelin/contracts/utils/Strings.sol";
import { Test } from "forge-std/Test.sol";

import { MarketDeployer } from "../../script/MarketDeployer.sol";
import { TestUSDC } from "../../script/local/TestUSDC.sol";
import { AgenticCommerce } from "../../src/AgenticCommerce.sol";
import { IAgenticCommerce } from "../../src/interfaces/IAgenticCommerce.sol";
import { IVerificationCourt } from "../../src/interfaces/IVerificationCourt.sol";
import { MarketHook } from "../../src/MarketHook.sol";
import { VerificationCourt } from "../../src/VerificationCourt.sol";

/// @notice Market with the MVP parameters of PRD section 8.3, plus helpers that walk a job through its life.
abstract contract MarketTest is Test, MarketDeployer {
    uint256 internal constant ONE = 1e6;
    uint256 internal constant BUDGET = 50 * ONE;
    uint256 internal constant MAX_BUDGET = 100 * ONE;
    uint256 internal constant FEE_PER_VOTE = ONE / 2;
    uint256 internal constant PLATFORM_FEE_BPS = 200;
    uint256 internal constant COMMIT_DURATION = 30 minutes;
    uint256 internal constant REVEAL_DURATION = 15 minutes;
    uint256 internal constant SETTLEMENT_WINDOW = 6 hours;
    uint256 internal constant WORK_SECONDS = 4 hours;
    uint256 internal constant OFFER_WINDOW = 24 hours;

    bytes32 internal constant SPEC_HASH = keccak256("spec");
    bytes32 internal constant PATCH_HASH = keccak256("patch");
    bytes32 internal constant RESULT = keccak256("result");
    bytes32 internal constant OTHER_RESULT = keccak256("another result");

    IVerificationCourt.Verdict internal constant PASS = IVerificationCourt.Verdict.Pass;
    IVerificationCourt.Verdict internal constant FAIL = IVerificationCourt.Verdict.Fail;
    IVerificationCourt.Verdict internal constant INVALID = IVerificationCourt.Verdict.Invalid;

    TestUSDC internal usdc;
    AgenticCommerce internal commerce;
    VerificationCourt internal court;
    MarketHook internal hook;

    address internal owner = makeAddr("owner");
    address internal treasury = makeAddr("treasury");
    address internal client = makeAddr("client");
    address internal stranger = makeAddr("stranger");
    Account internal provider = makeAccount("provider");
    address[] internal verifiers;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        usdc = new TestUSDC();
        for (uint256 i = 0; i < 3; ++i) {
            verifiers.push(makeAddr(string.concat("verifier", vm.toString(i))));
        }
        _install(_deployMarket(_config(verifiers, 2), address(this)));
        usdc.mint(client, 1_000 * ONE);
    }

    function _config(address[] memory panel, uint256 quorum) internal view returns (MarketConfig memory) {
        return MarketConfig({
            token: usdc,
            owner: owner,
            treasury: treasury,
            platformFeeBps: PLATFORM_FEE_BPS,
            panel: panel,
            quorum: quorum,
            commitDuration: COMMIT_DURATION,
            revealDuration: REVEAL_DURATION,
            feePerVote: FEE_PER_VOTE,
            settlementWindow: SETTLEMENT_WINDOW,
            maxBudget: MAX_BUDGET
        });
    }

    function _install(Market memory market) internal {
        commerce = market.commerce;
        court = market.court;
        hook = market.hook;
        vm.startPrank(client);
        usdc.approve(address(commerce), type(uint256).max);
        usdc.approve(address(court), type(uint256).max);
        vm.stopPrank();
    }

    // ------------------------------------------------------------- Job stages

    function _specDescription() internal pure returns (string memory) {
        return Strings.toHexString(uint256(SPEC_HASH), 32);
    }

    function _defaultExpiry() internal view returns (uint256) {
        return block.timestamp + OFFER_WINDOW + WORK_SECONDS + SETTLEMENT_WINDOW;
    }

    function _openJob() internal returns (uint256 jobId) {
        vm.prank(client);
        jobId = commerce.createJob(
            address(0), address(court), _defaultExpiry(), _specDescription(), address(hook)
        );
    }

    function _offer(uint256 jobId, uint256 price) internal view returns (MarketHook.Offer memory) {
        return MarketHook.Offer({
            jobId: jobId,
            specHash: SPEC_HASH,
            provider: provider.addr,
            price: price,
            workSeconds: WORK_SECONDS,
            expiresAt: block.timestamp + OFFER_WINDOW
        });
    }

    function _signed(MarketHook.Offer memory offer, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, hook.hashOffer(offer));
        return abi.encode(offer, abi.encodePacked(r, s, v));
    }

    function _awardedJob(uint256 price) internal returns (uint256 jobId) {
        jobId = _openJob();
        bytes memory acceptance = _signed(_offer(jobId, price), provider.key);
        vm.startPrank(client);
        commerce.setProvider(jobId, provider.addr, acceptance);
        commerce.setBudget(jobId, price, "");
        vm.stopPrank();
    }

    function _fundedJob() internal returns (uint256 jobId) {
        return _fundedJob(BUDGET);
    }

    function _fundedJob(uint256 price) internal returns (uint256 jobId) {
        jobId = _awardedJob(price);
        vm.startPrank(client);
        court.prepay(jobId);
        commerce.fund(jobId, price, "");
        vm.stopPrank();
    }

    function _submittedJob() internal returns (uint256 jobId) {
        jobId = _fundedJob();
        _submit(jobId);
    }

    function _submit(uint256 jobId) internal {
        vm.prank(provider.addr);
        commerce.submit(jobId, PATCH_HASH, "");
    }

    // ------------------------------------------------------------------ Votes

    function _salt(address verifier) internal pure returns (bytes32) {
        return keccak256(abi.encode("salt", verifier));
    }

    function _commit(uint256 jobId, address verifier, IVerificationCourt.Verdict verdict, bytes32 result)
        internal
    {
        bytes32 commitment = court.commitmentOf(jobId, verifier, verdict, result, _salt(verifier));
        vm.prank(verifier);
        court.commit(jobId, commitment);
    }

    function _reveal(uint256 jobId, address verifier, IVerificationCourt.Verdict verdict, bytes32 result)
        internal
    {
        vm.prank(verifier);
        court.reveal(jobId, verdict, result, _salt(verifier));
    }

    /// @dev Whole panel locks and opens the same vote.
    function _voteAll(uint256 jobId, IVerificationCourt.Verdict verdict, bytes32 result) internal {
        for (uint256 i = 0; i < verifiers.length; ++i) {
            _commit(jobId, verifiers[i], verdict, result);
        }
        for (uint256 i = 0; i < verifiers.length; ++i) {
            _reveal(jobId, verifiers[i], verdict, result);
        }
    }

    // ----------------------------------------------------------------- Checks

    function _assertStatus(uint256 jobId, IAgenticCommerce.JobStatus expected) internal view {
        assertEq(uint8(commerce.getJob(jobId).status), uint8(expected), "job status");
    }
}
