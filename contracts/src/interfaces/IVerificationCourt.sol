// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @title IVerificationCourt
/// @notice Evaluator contract. A fixed panel votes by commit and reveal, and a quorum decides.
interface IVerificationCourt {
    /// @dev A verifier may vote Pass, Fail or Invalid. Inconclusive is only ever an outcome.
    enum Verdict {
        None,
        Pass,
        Fail,
        Invalid,
        Inconclusive
    }

    struct Round {
        bytes32 deliverable;
        uint64 commitDeadline;
        uint64 revealDeadline;
        uint8 commits;
        uint8 reveals;
        bool finalized;
        Verdict verdict;
        bytes32 resultHash;
    }

    struct Vote {
        bytes32 commitment;
        bytes32 resultHash;
        Verdict verdict;
    }

    event VerificationPrepaid(uint256 indexed jobId, address indexed client, uint256 amount);
    event RoundOpened(
        uint256 indexed jobId,
        uint256 indexed round,
        bytes32 deliverable,
        uint256 commitDeadline,
        uint256 revealDeadline
    );
    event VoteCommitted(
        uint256 indexed jobId, uint256 indexed round, address indexed verifier, bytes32 commitment
    );
    event RevealStarted(uint256 indexed jobId, uint256 indexed round, uint256 revealDeadline);
    event VoteRevealed(
        uint256 indexed jobId,
        uint256 indexed round,
        address indexed verifier,
        Verdict verdict,
        bytes32 resultHash
    );
    event VerdictFinalized(
        uint256 indexed jobId, uint256 indexed round, Verdict verdict, bytes32 resultHash, uint256 agreeing
    );
    event NoSubmissionRejected(uint256 indexed jobId);
    event VerifierPaid(uint256 indexed jobId, address indexed verifier, uint256 amount);
    event VerificationFeeReturned(uint256 indexed jobId, address indexed client, uint256 amount);
    event Withdrawn(address indexed account, uint256 amount);

    error Unauthorized();
    error ZeroAddress();
    error InvalidPanel();
    error InvalidQuorum();
    error InvalidDuration();
    error NotMarketJob();
    error WrongJobStatus();
    error AlreadyPrepaid();
    error NotOnPanel();
    error RoundNotOpen();
    error CommitClosed();
    error EmptyCommitment();
    error AlreadyCommitted();
    error RevealNotOpen();
    error RevealClosed();
    error InvalidVerdict();
    error AlreadyRevealed();
    error CommitmentMismatch();
    error VotingStillOpen();
    error AlreadyFinalized();
    error SubmissionStillOpen();
    error NothingToReclaim();
    error NothingToWithdraw();

    function prepay(uint256 jobId) external;
    function openRound(uint256 jobId, bytes32 deliverable) external;
    function commit(uint256 jobId, bytes32 commitment) external;
    function reveal(uint256 jobId, Verdict verdict, bytes32 resultHash, bytes32 salt) external;
    function finalize(uint256 jobId) external;
    function rejectNoSubmission(uint256 jobId) external;
    function reclaimPrepaid(uint256 jobId) external;
    function withdraw() external;

    function prepaidOf(uint256 jobId) external view returns (uint256);
    function commitDuration() external view returns (uint256);
    function revealDuration() external view returns (uint256);
}
