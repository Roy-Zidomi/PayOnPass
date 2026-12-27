// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { Ownable, Ownable2Step } from "@openzeppelin/contracts/access/Ownable2Step.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";
import { ReentrancyGuardTransient } from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import { SafeCast } from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import { IACPHook } from "./interfaces/IACPHook.sol";
import { IAgenticCommerce } from "./interfaces/IAgenticCommerce.sol";

/// @title AgenticCommerce
/// @notice ERC-8183 job escrow. Holds the budget from funding until exactly one payout or refund.
/// @dev The owner can stop new jobs and new funding. It cannot move funds, change the fee, or stop a
/// submission, a verdict, or a refund (OPS-3).
contract AgenticCommerce is IAgenticCommerce, Ownable2Step, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;
    using SafeCast for uint256;

    /// @notice Upper bound of gas one hook callback may use.
    uint256 public constant HOOK_GAS_LIMIT = 1_000_000;
    uint256 private constant BPS = 10_000;

    IERC20 public immutable paymentToken;
    address public immutable treasury;
    uint256 public immutable platformFeeBps;

    uint256 public jobCount;
    /// @notice Fees earned but not yet sent to the treasury. Kept apart from every job budget.
    uint256 public accruedFees;

    mapping(uint256 jobId => Job) private _jobs;
    mapping(uint256 jobId => string) private _descriptions;

    constructor(IERC20 paymentToken_, address treasury_, uint256 platformFeeBps_, address owner_)
        Ownable(owner_)
    {
        if (address(paymentToken_) == address(0) || treasury_ == address(0)) revert ZeroAddress();
        if (platformFeeBps_ > BPS) revert FeeTooHigh();
        paymentToken = paymentToken_;
        treasury = treasury_;
        platformFeeBps = platformFeeBps_;
    }

    // ---------------------------------------------------------------- Client

    /// @notice Opens a job. The provider may stay empty until an offer is accepted.
    function createJob(
        address provider,
        address evaluator,
        uint256 expiredAt,
        string calldata description,
        address hook
    ) external whenNotPaused returns (uint256 jobId) {
        if (evaluator == address(0)) revert ZeroAddress();
        if (expiredAt <= block.timestamp) revert ExpiryNotInFuture();

        jobId = ++jobCount;
        Job storage job = _jobs[jobId];
        job.client = msg.sender;
        job.provider = provider;
        job.expiredAt = expiredAt.toUint64();
        job.evaluator = evaluator;
        job.hook = hook;
        _descriptions[jobId] = description;

        emit JobCreated(jobId, msg.sender, provider, evaluator, expiredAt);
        emit JobDescribed(jobId, hook, description);
    }

    function setProvider(uint256 jobId, address provider, bytes calldata optParams) external nonReentrant {
        Job storage job = _jobs[jobId];
        if (msg.sender != job.client) revert Unauthorized();
        if (job.status != JobStatus.Open) revert WrongStatus(job.status);
        if (job.provider != address(0)) revert ProviderAlreadySet();
        if (provider == address(0)) revert ZeroAddress();

        address hook = job.hook;
        bytes memory data = abi.encode(provider, optParams);
        _beforeAction(hook, jobId, data);
        job.provider = provider;
        emit ProviderSet(jobId, provider);
        _afterAction(hook, jobId, data);
    }

    /// @notice Client or provider sets the price while the job is open.
    function setBudget(uint256 jobId, uint256 amount, bytes calldata optParams) external nonReentrant {
        Job storage job = _jobs[jobId];
        if (msg.sender != job.client && msg.sender != job.provider) revert Unauthorized();
        if (job.status != JobStatus.Open) revert WrongStatus(job.status);

        address hook = job.hook;
        bytes memory data = abi.encode(amount, optParams);
        _beforeAction(hook, jobId, data);
        job.budget = amount.toUint96();
        emit BudgetSet(jobId, amount);
        _afterAction(hook, jobId, data);
    }

    /// @notice Locks the budget. Reverts if the budget is not the one the client agreed to.
    function fund(uint256 jobId, uint256 expectedBudget, bytes calldata optParams)
        external
        nonReentrant
        whenNotPaused
    {
        Job storage job = _jobs[jobId];
        if (msg.sender != job.client) revert Unauthorized();
        if (job.status != JobStatus.Open) revert WrongStatus(job.status);
        if (job.provider == address(0)) revert ProviderNotSet();
        uint256 budget = job.budget;
        if (budget == 0) revert ZeroBudget();
        if (budget != expectedBudget) revert BudgetMismatch(budget, expectedBudget);
        if (block.timestamp >= job.expiredAt) revert AlreadyExpired();

        address hook = job.hook;
        _beforeAction(hook, jobId, optParams);
        job.status = JobStatus.Funded;
        emit JobFunded(jobId, msg.sender, budget);
        paymentToken.safeTransferFrom(msg.sender, address(this), budget);
        _afterAction(hook, jobId, optParams);
    }

    // -------------------------------------------------------------- Provider

    function submit(uint256 jobId, bytes32 deliverable, bytes calldata optParams) external nonReentrant {
        Job storage job = _jobs[jobId];
        if (msg.sender != job.provider) revert Unauthorized();
        if (job.status != JobStatus.Funded) revert WrongStatus(job.status);

        address hook = job.hook;
        bytes memory data = abi.encode(deliverable, optParams);
        _beforeAction(hook, jobId, data);
        job.status = JobStatus.Submitted;
        emit JobSubmitted(jobId, msg.sender, deliverable);
        _afterAction(hook, jobId, data);
    }

    // ------------------------------------------------------------- Evaluator

    /// @notice Pays the provider. Only the evaluator, only after a submission.
    function complete(uint256 jobId, bytes32 reason, bytes calldata optParams) external nonReentrant {
        Job storage job = _jobs[jobId];
        if (msg.sender != job.evaluator) revert Unauthorized();
        if (job.status != JobStatus.Submitted) revert WrongStatus(job.status);

        address hook = job.hook;
        bytes memory data = abi.encode(reason, optParams);
        _beforeAction(hook, jobId, data);

        job.status = JobStatus.Completed;
        address provider = job.provider;
        uint256 budget = job.budget;
        uint256 fee = (budget * platformFeeBps) / BPS;
        uint256 payout = budget - fee;
        accruedFees += fee;
        emit JobCompleted(jobId, msg.sender, reason);
        emit PlatformFeeAccrued(jobId, fee);
        emit PaymentReleased(jobId, provider, payout);
        paymentToken.safeTransfer(provider, payout);

        _afterAction(hook, jobId, data);
    }

    /// @notice Client cancels an open job, or the evaluator rejects a funded or submitted one.
    function reject(uint256 jobId, bytes32 reason, bytes calldata optParams) external nonReentrant {
        Job storage job = _jobs[jobId];
        JobStatus status = job.status;
        bool escrowed = status == JobStatus.Funded || status == JobStatus.Submitted;
        if (!escrowed && status != JobStatus.Open) revert WrongStatus(status);
        if (msg.sender != (escrowed ? job.evaluator : job.client)) revert Unauthorized();

        address hook = job.hook;
        bytes memory data = abi.encode(reason, optParams);
        _beforeAction(hook, jobId, data);

        job.status = JobStatus.Rejected;
        emit JobRejected(jobId, msg.sender, reason);
        if (escrowed) _refund(jobId, job);

        _afterAction(hook, jobId, data);
    }

    // ---------------------------------------------------------------- Anyone

    /// @notice Returns the budget to the client after expiry. Never paused and never hooked (INV-5).
    function claimRefund(uint256 jobId) external nonReentrant {
        Job storage job = _jobs[jobId];
        if (job.status != JobStatus.Funded && job.status != JobStatus.Submitted) {
            revert WrongStatus(job.status);
        }
        if (block.timestamp < job.expiredAt) revert NotExpiredYet();

        job.status = JobStatus.Expired;
        emit JobExpired(jobId);
        _refund(jobId, job);
    }

    /// @notice Sends accrued platform fees to the fixed treasury address.
    /// @dev Pull based, so a treasury that cannot receive tokens never blocks a payout.
    function withdrawFees() external nonReentrant {
        uint256 amount = accruedFees;
        if (amount == 0) revert NothingToWithdraw();
        accruedFees = 0;
        emit PlatformFeesWithdrawn(treasury, amount);
        paymentToken.safeTransfer(treasury, amount);
    }

    // ----------------------------------------------------------------- Owner

    /// @notice Stops createJob and fund. Everything that lets a running job finish stays open.
    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // ----------------------------------------------------------------- Views

    function getJob(uint256 jobId) external view returns (Job memory) {
        return _jobs[jobId];
    }

    function descriptionOf(uint256 jobId) external view returns (string memory) {
        return _descriptions[jobId];
    }

    // -------------------------------------------------------------- Internal

    function _refund(uint256 jobId, Job storage job) private {
        address client = job.client;
        uint256 budget = job.budget;
        emit Refunded(jobId, client, budget);
        paymentToken.safeTransfer(client, budget);
    }

    function _beforeAction(address hook, uint256 jobId, bytes memory data) private {
        if (hook != address(0)) IACPHook(hook).beforeAction{ gas: HOOK_GAS_LIMIT }(jobId, msg.sig, data);
    }

    function _afterAction(address hook, uint256 jobId, bytes memory data) private {
        if (hook != address(0)) IACPHook(hook).afterAction{ gas: HOOK_GAS_LIMIT }(jobId, msg.sig, data);
    }
}
