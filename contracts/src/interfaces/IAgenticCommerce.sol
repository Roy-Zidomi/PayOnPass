// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

/// @title IAgenticCommerce
/// @notice Job escrow that follows the text of ERC-8183 where the text and its sample code disagree.
/// @dev Differences are listed in docs/decisions/0010-erc-8183-conformance.md.
interface IAgenticCommerce {
    enum JobStatus {
        Open,
        Funded,
        Submitted,
        Completed,
        Rejected,
        Expired
    }

    /// @dev Field order packs client with budget, and provider with expiredAt and status.
    struct Job {
        address client;
        uint96 budget;
        address provider;
        uint64 expiredAt;
        JobStatus status;
        address evaluator;
        address hook;
    }

    event JobCreated(
        uint256 indexed jobId,
        address indexed client,
        address indexed provider,
        address evaluator,
        uint256 expiredAt
    );
    /// @dev Not in the ERC event list. Carries what an indexer cannot learn from JobCreated.
    event JobDescribed(uint256 indexed jobId, address indexed hook, string description);
    event ProviderSet(uint256 indexed jobId, address indexed provider);
    event BudgetSet(uint256 indexed jobId, uint256 amount);
    event JobFunded(uint256 indexed jobId, address indexed client, uint256 amount);
    event JobSubmitted(uint256 indexed jobId, address indexed provider, bytes32 deliverable);
    event JobCompleted(uint256 indexed jobId, address indexed evaluator, bytes32 reason);
    event JobRejected(uint256 indexed jobId, address indexed rejector, bytes32 reason);
    event JobExpired(uint256 indexed jobId);
    event PaymentReleased(uint256 indexed jobId, address indexed provider, uint256 amount);
    event Refunded(uint256 indexed jobId, address indexed client, uint256 amount);
    event PlatformFeeAccrued(uint256 indexed jobId, uint256 amount);
    event PlatformFeesWithdrawn(address indexed treasury, uint256 amount);

    error Unauthorized();
    error WrongStatus(JobStatus status);
    error ZeroAddress();
    error ZeroBudget();
    error ExpiryNotInFuture();
    error AlreadyExpired();
    error NotExpiredYet();
    error ProviderAlreadySet();
    error ProviderNotSet();
    error BudgetMismatch(uint256 budget, uint256 expectedBudget);
    error FeeTooHigh();
    error NothingToWithdraw();

    function createJob(
        address provider,
        address evaluator,
        uint256 expiredAt,
        string calldata description,
        address hook
    ) external returns (uint256 jobId);
    function setProvider(uint256 jobId, address provider, bytes calldata optParams) external;
    function setBudget(uint256 jobId, uint256 amount, bytes calldata optParams) external;
    function fund(uint256 jobId, uint256 expectedBudget, bytes calldata optParams) external;
    function submit(uint256 jobId, bytes32 deliverable, bytes calldata optParams) external;
    function complete(uint256 jobId, bytes32 reason, bytes calldata optParams) external;
    function reject(uint256 jobId, bytes32 reason, bytes calldata optParams) external;
    function claimRefund(uint256 jobId) external;

    function getJob(uint256 jobId) external view returns (Job memory);
    function descriptionOf(uint256 jobId) external view returns (string memory);
    function jobCount() external view returns (uint256);
}
