// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { ReentrancyGuardTransient } from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import { SafeCast } from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import { AgenticCommerce } from "./AgenticCommerce.sol";
import { IAgenticCommerce } from "./interfaces/IAgenticCommerce.sol";
import { IVerificationCourt } from "./interfaces/IVerificationCourt.sol";
import { MarketHook } from "./MarketHook.sol";

/// @title VerificationCourt
/// @notice The only evaluator of PayOnPass jobs. Verifiers lock a vote, then open it, and a quorum of equal
/// votes decides whether the escrow pays or refunds.
/// @dev No owner and no setters. Panel, quorum, durations and fee are fixed at deployment, so nobody can
/// change the rules of a job that is already running.
contract VerificationCourt is IVerificationCourt, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    /// @notice The MVP has one round. The number is part of every commitment and event.
    uint256 public constant ROUND = 1;
    uint256 public constant MAX_PANEL = 7;

    /// @notice Reasons passed to ERC-8183 `reject` when there is no agreed result hash.
    bytes32 public constant REASON_INCONCLUSIVE = keccak256("payonpass.inconclusive");
    bytes32 public constant REASON_NO_SUBMISSION = keccak256("payonpass.no-submission");

    AgenticCommerce public immutable commerce;
    MarketHook public immutable marketHook;
    IERC20 public immutable token;
    uint256 public immutable quorum;
    uint256 public immutable panelSize;
    uint256 public immutable commitDuration;
    uint256 public immutable revealDuration;
    uint256 public immutable feePerVote;

    address[] private _panel;
    mapping(address account => bool) public isVerifier;

    mapping(uint256 jobId => uint256) public prepaidOf;
    mapping(address account => uint256) public creditOf;
    mapping(uint256 jobId => Round) private _rounds;
    mapping(uint256 jobId => mapping(address verifier => Vote)) private _votes;

    /// @param marketHook_ Address the hook will have. The hook needs this court in its constructor, so the
    /// deployer computes the address first and both sides stay immutable.
    constructor(
        AgenticCommerce commerce_,
        MarketHook marketHook_,
        address[] memory panel_,
        uint256 quorum_,
        uint256 commitDuration_,
        uint256 revealDuration_,
        uint256 feePerVote_
    ) {
        if (address(commerce_) == address(0) || address(marketHook_) == address(0)) {
            revert ZeroAddress();
        }
        uint256 size = panel_.length;
        if (size == 0 || size > MAX_PANEL) revert InvalidPanel();
        // A strict majority means two different results can never both reach quorum.
        if (quorum_ * 2 <= size || quorum_ > size) revert InvalidQuorum();
        if (commitDuration_ == 0 || revealDuration_ == 0 || commitDuration_ + revealDuration_ > 30 days) {
            revert InvalidDuration();
        }

        for (uint256 i = 0; i < size; ++i) {
            address verifier = panel_[i];
            // forge-lint: disable-next-line(require-revert-in-loop)
            if (verifier == address(0) || isVerifier[verifier]) revert InvalidPanel();
            isVerifier[verifier] = true;
        }

        commerce = commerce_;
        marketHook = marketHook_;
        token = commerce_.paymentToken();
        _panel = panel_;
        panelSize = size;
        quorum = quorum_;
        commitDuration = commitDuration_;
        revealDuration = revealDuration_;
        feePerVote = feePerVote_;
    }

    // ---------------------------------------------------------------- Client

    /// @notice Pays every verifier fee up front, apart from the budget (DNA-2).
    function prepay(uint256 jobId) external nonReentrant {
        IAgenticCommerce.Job memory job = _marketJob(jobId);
        if (msg.sender != job.client) revert Unauthorized();
        if (job.status != IAgenticCommerce.JobStatus.Open) revert WrongJobStatus();
        if (prepaidOf[jobId] != 0) revert AlreadyPrepaid();

        uint256 amount = verificationFee();
        prepaidOf[jobId] = amount;
        emit VerificationPrepaid(jobId, msg.sender, amount);
        token.safeTransferFrom(msg.sender, address(this), amount);
    }

    // ------------------------------------------------------------ MarketHook

    /// @dev Called inside the provider's `submit`. A job is submitted at most once, so this runs once per job.
    function openRound(uint256 jobId, bytes32 deliverable) external {
        if (msg.sender != address(marketHook)) revert Unauthorized();
        Round storage round = _rounds[jobId];
        uint256 commitDeadline = block.timestamp + commitDuration;
        uint256 revealDeadline = commitDeadline + revealDuration;
        round.deliverable = deliverable;
        round.commitDeadline = commitDeadline.toUint64();
        round.revealDeadline = revealDeadline.toUint64();
        emit RoundOpened(jobId, ROUND, deliverable, commitDeadline, revealDeadline);
    }

    // ------------------------------------------------------------- Verifiers

    /// @notice Locks a vote. The value must come from `commitmentOf` for the same verifier (VRF-2).
    function commit(uint256 jobId, bytes32 commitment) external {
        if (!isVerifier[msg.sender]) revert NotOnPanel();
        Round storage round = _openRound(jobId);
        if (_commitPhaseOver(round)) revert CommitClosed();
        if (commitment == bytes32(0)) revert EmptyCommitment();
        Vote storage vote = _votes[jobId][msg.sender];
        if (vote.commitment != bytes32(0)) revert AlreadyCommitted();

        vote.commitment = commitment;
        uint8 commits = ++round.commits;
        emit VoteCommitted(jobId, ROUND, msg.sender, commitment);

        // Everyone has locked in, so there is nothing left to wait for (VRF-3).
        if (commits == panelSize) {
            uint256 revealDeadline = block.timestamp + revealDuration;
            round.revealDeadline = revealDeadline.toUint64();
            emit RevealStarted(jobId, ROUND, revealDeadline);
        }
    }

    /// @notice Opens a locked vote. A copied commitment fails here because it hashes the verifier address.
    function reveal(uint256 jobId, Verdict verdict, bytes32 resultHash, bytes32 salt) external {
        Round storage round = _openRound(jobId);
        if (!_commitPhaseOver(round)) revert RevealNotOpen();
        if (block.timestamp > round.revealDeadline) revert RevealClosed();
        if (verdict == Verdict.None || verdict == Verdict.Inconclusive) revert InvalidVerdict();
        Vote storage vote = _votes[jobId][msg.sender];
        if (vote.verdict != Verdict.None) revert AlreadyRevealed();
        if (
            vote.commitment == bytes32(0)
                || vote.commitment != commitmentOf(jobId, msg.sender, verdict, resultHash, salt)
        ) revert CommitmentMismatch();

        vote.verdict = verdict;
        vote.resultHash = resultHash;
        ++round.reveals;
        emit VoteRevealed(jobId, ROUND, msg.sender, verdict, resultHash);
    }

    // ---------------------------------------------------------------- Anyone

    /// @notice Counts the votes, pays the verifiers that agreed, and settles the escrow. Works once per job.
    /// @dev If the job already expired and was refunded, only the verification fee is left to settle.
    function finalize(uint256 jobId) external nonReentrant {
        Round storage round = _openRound(jobId);
        if (round.finalized) revert AlreadyFinalized();
        if (!_votingOver(round)) revert VotingStillOpen();

        (Verdict verdict, bytes32 resultHash, uint256 agreeing) = _tally(jobId);
        round.finalized = true;
        round.verdict = verdict;
        round.resultHash = resultHash;
        emit VerdictFinalized(jobId, ROUND, verdict, resultHash, agreeing);

        uint256 unused = _takePrepaid(jobId);
        if (verdict != Verdict.Inconclusive) unused -= _creditQuorum(jobId, verdict, resultHash);

        // Every function that touches credits is nonReentrant, so nothing can slip in during these calls.
        // forge-lint: disable-start(reentrancy-no-eth)
        IAgenticCommerce.Job memory job = commerce.getJob(jobId);
        if (job.status == IAgenticCommerce.JobStatus.Submitted) {
            if (verdict == Verdict.Pass) {
                commerce.complete(jobId, resultHash, "");
            } else {
                bytes32 reason = verdict == Verdict.Inconclusive ? REASON_INCONCLUSIVE : resultHash;
                commerce.reject(jobId, reason, "");
            }
        }
        // forge-lint: disable-end(reentrancy-no-eth)
        _returnToClient(jobId, job.client, unused);
    }

    /// @notice Rejects a funded job whose provider missed the submit deadline. No need to wait for expiry.
    function rejectNoSubmission(uint256 jobId) external nonReentrant {
        IAgenticCommerce.Job memory job = _marketJob(jobId);
        if (job.status != IAgenticCommerce.JobStatus.Funded) revert WrongJobStatus();
        if (block.timestamp <= marketHook.submitDeadline(job.expiredAt)) revert SubmissionStillOpen();

        uint256 unused = _takePrepaid(jobId);
        emit NoSubmissionRejected(jobId);
        commerce.reject(jobId, REASON_NO_SUBMISSION, "");
        _returnToClient(jobId, job.client, unused);
    }

    /// @notice Returns the fee of a job that ended before any round: cancelled while open, or expired.
    function reclaimPrepaid(uint256 jobId) external nonReentrant {
        IAgenticCommerce.Job memory job = commerce.getJob(jobId);
        bool ended = job.status == IAgenticCommerce.JobStatus.Rejected
            || job.status == IAgenticCommerce.JobStatus.Expired;
        // A round that was opened is settled by finalize, which also pays the verifiers.
        if (!ended || _rounds[jobId].commitDeadline != 0) revert WrongJobStatus();
        uint256 unused = _takePrepaid(jobId);
        if (unused == 0) revert NothingToReclaim();
        _returnToClient(jobId, job.client, unused);
    }

    /// @notice Pays out credits. Verifiers pull their fees, so one of them cannot block a payout.
    function withdraw() external nonReentrant {
        uint256 amount = creditOf[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        creditOf[msg.sender] = 0;
        emit Withdrawn(msg.sender, amount);
        token.safeTransfer(msg.sender, amount);
    }

    // ----------------------------------------------------------------- Views

    function verificationFee() public view returns (uint256) {
        return feePerVote * panelSize;
    }

    /// @notice The value a verifier locks. Same formula as section 8.2 of the PRD.
    function commitmentOf(uint256 jobId, address verifier, Verdict verdict, bytes32 resultHash, bytes32 salt)
        public
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encode(block.chainid, address(this), jobId, ROUND, verifier, verdict, resultHash, salt)
        );
    }

    function roundOf(uint256 jobId) external view returns (Round memory) {
        return _rounds[jobId];
    }

    function voteOf(uint256 jobId, address verifier) external view returns (Vote memory) {
        return _votes[jobId][verifier];
    }

    function panel() external view returns (address[] memory) {
        return _panel;
    }

    /// @notice True once `finalize` will succeed.
    function canFinalize(uint256 jobId) external view returns (bool) {
        Round storage round = _rounds[jobId];
        return round.commitDeadline != 0 && !round.finalized && _votingOver(round);
    }

    // -------------------------------------------------------------- Internal

    function _marketJob(uint256 jobId) private view returns (IAgenticCommerce.Job memory job) {
        job = commerce.getJob(jobId);
        // TGS-4: jobs with another evaluator or hook are not ours to judge.
        if (job.evaluator != address(this) || job.hook != address(marketHook)) revert NotMarketJob();
    }

    function _openRound(uint256 jobId) private view returns (Round storage round) {
        round = _rounds[jobId];
        if (round.commitDeadline == 0) revert RoundNotOpen();
    }

    function _commitPhaseOver(Round storage round) private view returns (bool) {
        return round.commits == panelSize || block.timestamp > round.commitDeadline;
    }

    /// @dev Over when every locked vote is open, or when time has run out.
    function _votingOver(Round storage round) private view returns (bool) {
        if (!_commitPhaseOver(round)) return false;
        return round.reveals == round.commits || block.timestamp > round.revealDeadline;
    }

    /// @dev A vote counts as equal only if verdict and result hash are both equal.
    function _tally(uint256 jobId) private view returns (Verdict, bytes32, uint256) {
        for (uint256 i = 0; i < panelSize; ++i) {
            Vote storage candidate = _votes[jobId][_panel[i]];
            Verdict verdict = candidate.verdict;
            if (verdict == Verdict.None) continue;
            bytes32 resultHash = candidate.resultHash;
            uint256 agreeing = 0;
            for (uint256 j = 0; j < panelSize; ++j) {
                Vote storage other = _votes[jobId][_panel[j]];
                if (other.verdict == verdict && other.resultHash == resultHash) ++agreeing;
            }
            if (agreeing >= quorum) return (verdict, resultHash, agreeing);
        }
        return (Verdict.Inconclusive, bytes32(0), 0);
    }

    /// @dev Same fee for every verdict (INV-9).
    function _creditQuorum(uint256 jobId, Verdict verdict, bytes32 resultHash)
        private
        returns (uint256 paid)
    {
        for (uint256 i = 0; i < panelSize; ++i) {
            address verifier = _panel[i];
            Vote storage vote = _votes[jobId][verifier];
            if (vote.verdict != verdict || vote.resultHash != resultHash) continue;
            creditOf[verifier] += feePerVote;
            paid += feePerVote;
            emit VerifierPaid(jobId, verifier, feePerVote);
        }
    }

    function _takePrepaid(uint256 jobId) private returns (uint256 amount) {
        amount = prepaidOf[jobId];
        prepaidOf[jobId] = 0;
    }

    /// @dev Falls back to a credit when the token refuses the transfer, so a verdict never gets stuck on it.
    function _returnToClient(uint256 jobId, address client, uint256 amount) private {
        if (amount == 0) return;
        emit VerificationFeeReturned(jobId, client, amount);
        if (!token.trySafeTransfer(client, amount)) creditOf[client] += amount;
    }
}
