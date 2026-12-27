// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { Strings } from "@openzeppelin/contracts/utils/Strings.sol";
import { CommonBase } from "forge-std/Base.sol";
import { StdCheats } from "forge-std/StdCheats.sol";
import { StdUtils } from "forge-std/StdUtils.sol";

import { TestUSDC } from "../../script/local/TestUSDC.sol";
import { AgenticCommerce } from "../../src/AgenticCommerce.sol";
import { IACPHook } from "../../src/interfaces/IACPHook.sol";
import { IAgenticCommerce } from "../../src/interfaces/IAgenticCommerce.sol";
import { IVerificationCourt } from "../../src/interfaces/IVerificationCourt.sol";
import { MarketHook } from "../../src/MarketHook.sol";
import { VerificationCourt } from "../../src/VerificationCourt.sol";

/// @notice Accepts everything until it is broken, then reverts on every call.
contract BreakableHook is IACPHook {
    bool public broken;

    error Broken();

    function breakIt() external {
        broken = true;
    }

    function beforeAction(uint256, bytes4, bytes calldata) external view {
        if (broken) revert Broken();
    }

    function afterAction(uint256, bytes4, bytes calldata) external view {
        if (broken) revert Broken();
    }

    function supportsInterface(bytes4) external pure returns (bool) {
        return true;
    }
}

/// @notice Drives the market with random actions from many accounts.
/// @dev Actions that the rules forbid are tried on purpose. `violations` counts the ones that got through.
contract MarketHandler is CommonBase, StdCheats, StdUtils {
    uint256 public constant MAX_JOBS = 10;
    uint256 private constant ONE = 1e6;
    bytes32 private constant SPEC_HASH = keccak256("spec");

    TestUSDC public immutable usdc;
    AgenticCommerce public immutable commerce;
    VerificationCourt public immutable court;
    MarketHook public immutable hook;
    BreakableHook public immutable brokenHook;
    address public immutable owner;

    address[] public clients;
    Account[] private _providers;
    address[] private _panel;

    /// @notice Tokens that left the escrow for a job, plus the platform fee taken from it.
    mapping(uint256 jobId => uint256) public settled;
    /// @notice How many times escrow money moved out for a job.
    mapping(uint256 jobId => uint256) public settlements;
    mapping(uint256 jobId => bool) public wasFunded;
    mapping(uint256 jobId => IAgenticCommerce.JobStatus) public terminalStatus;
    mapping(uint256 jobId => bool) public isTerminal;
    mapping(uint256 jobId => mapping(address verifier => uint256)) public commitsBy;
    mapping(uint256 jobId => mapping(address verifier => uint256)) public revealsBy;
    mapping(bytes32 action => uint256) public count;

    struct Ballot {
        IVerificationCourt.Verdict verdict;
        bytes32 result;
    }
    mapping(uint256 jobId => mapping(address verifier => Ballot)) private _ballots;

    uint256 public violations;
    string public lastViolation;

    constructor(
        TestUSDC usdc_,
        AgenticCommerce commerce_,
        VerificationCourt court_,
        MarketHook hook_,
        address owner_
    ) {
        usdc = usdc_;
        commerce = commerce_;
        court = court_;
        hook = hook_;
        owner = owner_;
        brokenHook = new BreakableHook();
        _panel = court_.panel();
        for (uint256 i = 0; i < 3; ++i) {
            address client = makeAddr(string.concat("invariant client ", Strings.toString(i)));
            clients.push(client);
            _providers.push(makeAccount(string.concat("invariant provider ", Strings.toString(i))));
            usdc_.mint(client, 1_000_000 * ONE);
            vm.startPrank(client);
            usdc_.approve(address(commerce_), type(uint256).max);
            usdc_.approve(address(court_), type(uint256).max);
            vm.stopPrank();
        }
    }

    // ------------------------------------------------------- Normal behaviour

    function createJob(uint256 clientSeed, uint256 lifetime) external {
        if (commerce.jobCount() >= MAX_JOBS || commerce.paused()) return;
        address client = clients[clientSeed % clients.length];
        lifetime = bound(lifetime, 8 hours, 30 hours);
        string memory description = Strings.toHexString(uint256(SPEC_HASH), 32);
        vm.prank(client);
        commerce.createJob(address(0), address(court), block.timestamp + lifetime, description, address(hook));
        ++count["createJob"];
    }

    function award(uint256 jobSeed, uint256 providerSeed, uint256 price) external {
        uint256 jobId = _find(jobSeed, IAgenticCommerce.JobStatus.Open);
        if (jobId == 0 || commerce.getJob(jobId).provider != address(0)) return;
        Account memory provider = _providers[providerSeed % _providers.length];
        price = bound(price, 1, hook.maxBudget());
        MarketHook.Offer memory offer = MarketHook.Offer({
            jobId: jobId,
            specHash: SPEC_HASH,
            provider: provider.addr,
            price: price,
            workSeconds: 1 hours,
            expiresAt: block.timestamp + 1 hours
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(provider.key, hook.hashOffer(offer));
        address client = commerce.getJob(jobId).client;
        vm.startPrank(client);
        commerce.setProvider(jobId, provider.addr, abi.encode(offer, abi.encodePacked(r, s, v)));
        commerce.setBudget(jobId, price, "");
        vm.stopPrank();
        ++count["award"];
    }

    function prepay(uint256 jobSeed) external {
        uint256 jobId = _find(jobSeed, IAgenticCommerce.JobStatus.Open);
        if (jobId == 0 || court.prepaidOf(jobId) != 0 || commerce.getJob(jobId).hook != address(hook)) {
            return;
        }
        vm.prank(commerce.getJob(jobId).client);
        court.prepay(jobId);
        ++count["prepay"];
    }

    function fund(uint256 jobSeed) external {
        uint256 jobId = _find(jobSeed, IAgenticCommerce.JobStatus.Open);
        if (jobId == 0 || commerce.paused()) return;
        IAgenticCommerce.Job memory job = commerce.getJob(jobId);
        if (job.budget == 0 || court.prepaidOf(jobId) == 0) return;
        if (block.timestamp + 1 hours > hook.submitDeadline(job.expiredAt)) return;
        vm.prank(job.client);
        commerce.fund(jobId, job.budget, "");
        wasFunded[jobId] = true;
        ++count["fund"];
    }

    function cancel(uint256 jobSeed) external {
        // Rare, otherwise few jobs would ever be funded.
        if (jobSeed % 5 != 0) return;
        uint256 jobId = _find(jobSeed, IAgenticCommerce.JobStatus.Open);
        if (jobId == 0) return;
        vm.prank(commerce.getJob(jobId).client);
        commerce.reject(jobId, 0, "");
        _recordTerminal(jobId);
        ++count["cancel"];
    }

    /// @dev Tries at any time. Too late must fail (INV-6), in time must work.
    function submit(uint256 jobSeed, bytes32 deliverable) external {
        uint256 jobId = _find(jobSeed, IAgenticCommerce.JobStatus.Funded);
        if (jobId == 0) return;
        IAgenticCommerce.Job memory job = commerce.getJob(jobId);
        if (job.hook != address(hook)) return;
        bool late = block.timestamp > hook.submitDeadline(job.expiredAt);
        vm.prank(job.provider);
        try commerce.submit(jobId, deliverable, "") {
            if (late) _violation("submitted after the deadline");
            ++count["submit"];
        } catch {
            if (!late) _violation("submission in time was refused");
            ++count["lateSubmit"];
        }
    }

    /// @dev Tries at any time, and also a second time.
    function commit(uint256 jobSeed, uint256 verifierSeed, uint256 voteSeed) external {
        uint256 jobId = _find(jobSeed, IAgenticCommerce.JobStatus.Submitted);
        if (jobId == 0) return;
        address verifier = _panel[verifierSeed % _panel.length];
        Ballot memory ballot = _ballot(voteSeed);
        bytes32 commitment =
            court.commitmentOf(jobId, verifier, ballot.verdict, ballot.result, _salt(verifier));
        vm.prank(verifier);
        try court.commit(jobId, commitment) {
            ++commitsBy[jobId][verifier];
            _ballots[jobId][verifier] = ballot;
            ++count["commit"];
        } catch {
            ++count["refusedCommit"];
        }
    }

    function reveal(uint256 jobSeed, uint256 verifierSeed) external {
        uint256 jobId = _find(jobSeed, IAgenticCommerce.JobStatus.Submitted);
        if (jobId == 0) return;
        address verifier = _panel[verifierSeed % _panel.length];
        Ballot memory ballot = _ballots[jobId][verifier];
        vm.prank(verifier);
        try court.reveal(jobId, ballot.verdict, ballot.result, _salt(verifier)) {
            ++revealsBy[jobId][verifier];
            ++count["reveal"];
        } catch {
            ++count["refusedReveal"];
        }
    }

    function finalize(uint256 jobSeed) external {
        uint256 jobId = _findFinalizable(jobSeed);
        if (jobId == 0) return;
        (uint256 escrow, uint256 fees) = _escrow();
        uint256[] memory credits = _credits();

        court.finalize(jobId);

        _recordSettlement(jobId, escrow, fees);
        _checkVerifierPay(jobId, credits);
        IVerificationCourt.Verdict verdict = court.roundOf(jobId).verdict;
        if (verdict == IVerificationCourt.Verdict.Pass) ++count["finalizePass"];
        else if (verdict == IVerificationCourt.Verdict.Inconclusive) ++count["finalizeInconclusive"];
        else ++count["finalizeRefund"];

        // A keeper that sends the transaction twice must not pay twice (DNA-3).
        try court.finalize(jobId) {
            _violation("finalize worked twice");
        } catch { }
    }

    function rejectNoSubmission(uint256 jobSeed) external {
        uint256 jobId = _find(jobSeed, IAgenticCommerce.JobStatus.Funded);
        if (jobId == 0 || commerce.getJob(jobId).hook != address(hook)) return;
        bool late = block.timestamp > hook.submitDeadline(commerce.getJob(jobId).expiredAt);
        (uint256 escrow, uint256 fees) = _escrow();
        try court.rejectNoSubmission(jobId) {
            if (!late) _violation("rejected while the provider could still submit");
            _recordSettlement(jobId, escrow, fees);
            ++count["rejectNoSubmission"];
        } catch {
            if (late) _violation("missed deadline could not be rejected");
        }
    }

    /// @dev Tries on every job in escrow. Must work after expiry, whatever the hook does (INV-5).
    function claimRefund(uint256 jobSeed) external {
        uint256 jobId = _find(jobSeed, IAgenticCommerce.JobStatus.Funded);
        if (jobId == 0 || jobSeed % 2 == 0) {
            uint256 submitted = _find(jobSeed, IAgenticCommerce.JobStatus.Submitted);
            if (submitted != 0) jobId = submitted;
        }
        if (jobId == 0) return;
        bool expired = block.timestamp >= commerce.getJob(jobId).expiredAt;
        (uint256 escrow, uint256 fees) = _escrow();
        try commerce.claimRefund(jobId) {
            if (!expired) _violation("refunded before expiry");
            _recordSettlement(jobId, escrow, fees);
            ++count["claimRefund"];
        } catch {
            if (expired) _violation("refund after expiry was blocked");
        }
    }

    function reclaimPrepaid(uint256 jobSeed) external {
        uint256 total = commerce.jobCount();
        if (total == 0) return;
        uint256 jobId = jobSeed % total + 1;
        IAgenticCommerce.JobStatus status = commerce.getJob(jobId).status;
        try court.reclaimPrepaid(jobId) {
            bool ended =
                status == IAgenticCommerce.JobStatus.Rejected || status == IAgenticCommerce.JobStatus.Expired;
            if (!ended) _violation("fee of a running job was taken back");
            ++count["reclaimPrepaid"];
        } catch { }
    }

    function withdraw(uint256 verifierSeed) external {
        address verifier = _panel[verifierSeed % _panel.length];
        if (court.creditOf(verifier) == 0) return;
        vm.prank(verifier);
        court.withdraw();
        ++count["withdraw"];
    }

    function withdrawFees() external {
        if (commerce.accruedFees() == 0) return;
        commerce.withdrawFees();
        ++count["withdrawFees"];
    }

    function warp(uint256 secondsForward) external {
        vm.warp(block.timestamp + bound(secondsForward, 1 minutes, 3 hours));
        ++count["warp"];
    }

    function togglePause(uint256 seed) external {
        bool paused = commerce.paused();
        if (seed % 4 != 0 && !paused) return;
        vm.prank(owner);
        if (paused) commerce.unpause();
        else commerce.pause();
        ++count["togglePause"];
    }

    /// @dev A job outside the market, with a hook that turns hostile once the money is locked.
    function fundJobWithBrokenHook(uint256 clientSeed, uint256 amount) external {
        if (commerce.jobCount() >= MAX_JOBS || commerce.paused() || brokenHook.broken()) return;
        address client = clients[clientSeed % clients.length];
        amount = bound(amount, 1, 100 * ONE);
        vm.startPrank(client);
        uint256 jobId = commerce.createJob(
            _providers[0].addr, address(this), block.timestamp + 6 hours, "other market", address(brokenHook)
        );
        commerce.setBudget(jobId, amount, "");
        commerce.fund(jobId, amount, "");
        vm.stopPrank();
        brokenHook.breakIt();
        wasFunded[jobId] = true;
        ++count["brokenHook"];
    }

    // ------------------------------------------------------------- Bookkeeping

    function _escrow() private view returns (uint256 balance, uint256 fees) {
        return (usdc.balanceOf(address(commerce)), commerce.accruedFees());
    }

    function _recordSettlement(uint256 jobId, uint256 escrowBefore, uint256 feesBefore) private {
        (uint256 escrow, uint256 fees) = _escrow();
        uint256 moved = (escrowBefore - escrow) + (fees - feesBefore);
        if (moved != 0) {
            settled[jobId] += moved;
            ++settlements[jobId];
        }
        _recordTerminal(jobId);
    }

    function _recordTerminal(uint256 jobId) private {
        if (isTerminal[jobId]) return;
        isTerminal[jobId] = true;
        terminalStatus[jobId] = commerce.getJob(jobId).status;
    }

    function _credits() private view returns (uint256[] memory credits) {
        credits = new uint256[](_panel.length);
        for (uint256 i = 0; i < _panel.length; ++i) {
            credits[i] = court.creditOf(_panel[i]);
        }
    }

    /// @dev INV-9: an agreeing vote earns the fixed fee whatever the verdict, any other vote earns nothing.
    function _checkVerifierPay(uint256 jobId, uint256[] memory before) private {
        IVerificationCourt.Round memory round = court.roundOf(jobId);
        bool decided = round.verdict != IVerificationCourt.Verdict.Inconclusive;
        for (uint256 i = 0; i < _panel.length; ++i) {
            IVerificationCourt.Vote memory vote = court.voteOf(jobId, _panel[i]);
            bool agrees = decided && vote.verdict == round.verdict && vote.resultHash == round.resultHash;
            uint256 earned = court.creditOf(_panel[i]) - before[i];
            if (earned != (agrees ? court.feePerVote() : 0)) {
                _violation("verifier pay depends on the verdict");
            }
        }
    }

    function _violation(string memory what) private {
        ++violations;
        lastViolation = what;
    }

    function _salt(address verifier) private pure returns (bytes32) {
        return keccak256(abi.encode("salt", verifier));
    }

    /// @dev Mostly equal votes, so that a quorum is common and disagreement still happens.
    function _ballot(uint256 seed) private pure returns (Ballot memory) {
        uint256 roll = seed % 10;
        if (roll < 5) return Ballot(IVerificationCourt.Verdict.Pass, keccak256("a"));
        if (roll < 8) return Ballot(IVerificationCourt.Verdict.Fail, keccak256("b"));
        if (roll == 8) return Ballot(IVerificationCourt.Verdict.Invalid, keccak256("c"));
        return Ballot(IVerificationCourt.Verdict.Pass, keccak256("d"));
    }

    function _find(uint256 seed, IAgenticCommerce.JobStatus status) private view returns (uint256) {
        uint256 total = commerce.jobCount();
        for (uint256 i = 0; i < total; ++i) {
            uint256 jobId = (seed % total + i) % total + 1;
            if (commerce.getJob(jobId).status == status) return jobId;
        }
        return 0;
    }

    function _findFinalizable(uint256 seed) private view returns (uint256) {
        uint256 total = commerce.jobCount();
        for (uint256 i = 0; i < total; ++i) {
            uint256 jobId = (seed % total + i) % total + 1;
            if (court.canFinalize(jobId)) return jobId;
        }
        return 0;
    }
}
