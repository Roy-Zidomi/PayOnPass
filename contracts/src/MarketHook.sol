// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.24;

import { ERC165 } from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import { EIP712 } from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import { SignatureChecker } from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import { Strings } from "@openzeppelin/contracts/utils/Strings.sol";

import { IACPHook } from "./interfaces/IACPHook.sol";
import { IAgenticCommerce } from "./interfaces/IAgenticCommerce.sol";
import { IVerificationCourt } from "./interfaces/IVerificationCourt.sol";

/// @title MarketHook
/// @notice Policy of the PayOnPass market. Checks the signed offer, the prepaid verification fee and the
/// deadlines, and opens a verification round when work is submitted.
/// @dev It never looks at `complete` or `reject`, so it cannot stand between a verdict and the money.
contract MarketHook is IACPHook, ERC165, EIP712 {
    /// @notice What a provider signs off-chain (EIP-712).
    struct Offer {
        uint256 jobId;
        bytes32 specHash;
        address provider;
        uint256 price;
        uint256 workSeconds;
        uint256 expiresAt;
    }

    struct Terms {
        uint128 price;
        uint64 workSeconds;
    }

    bytes32 public constant OFFER_TYPEHASH = keccak256(
        "Offer(uint256 jobId,bytes32 specHash,address provider,uint256 price,uint256 workSeconds,uint256 expiresAt)"
    );

    IAgenticCommerce public immutable commerce;
    IVerificationCourt public immutable court;
    /// @notice T_settle in the PRD. Time kept free between the last submission and expiry.
    uint256 public immutable settlementWindow;
    uint256 public immutable maxBudget;

    mapping(uint256 jobId => Terms) private _terms;

    event OfferAccepted(uint256 indexed jobId, address indexed provider, uint256 price, uint256 workSeconds);

    error OnlyCommerce();
    error ZeroAddress();
    error SettlementWindowTooShort();
    error EvaluatorIsNotCourt();
    error OfferForAnotherJob();
    error OfferForAnotherSpec();
    error OfferForAnotherProvider();
    error OfferExpired();
    error OfferPriceOutOfRange();
    error OfferWithoutWorkTime();
    error InvalidOfferSignature();
    error NoAcceptedOffer();
    error BudgetDiffersFromOffer(uint256 amount, uint256 price);
    error VerificationNotPrepaid();
    error NotEnoughTimeToWork();
    error SubmissionClosed();

    modifier onlyCommerce() {
        if (msg.sender != address(commerce)) revert OnlyCommerce();
        _;
    }

    constructor(
        IAgenticCommerce commerce_,
        IVerificationCourt court_,
        uint256 settlementWindow_,
        uint256 maxBudget_
    ) EIP712("PayOnPass", "1") {
        if (address(commerce_) == address(0) || address(court_) == address(0)) {
            revert ZeroAddress();
        }
        // A round that starts at the last allowed second must still fit before expiry.
        if (settlementWindow_ <= court_.commitDuration() + court_.revealDuration()) {
            revert SettlementWindowTooShort();
        }
        commerce = commerce_;
        court = court_;
        settlementWindow = settlementWindow_;
        maxBudget = maxBudget_;
    }

    function beforeAction(uint256 jobId, bytes4 selector, bytes calldata data) external onlyCommerce {
        if (selector == IAgenticCommerce.setProvider.selector) {
            (address provider, bytes memory optParams) = abi.decode(data, (address, bytes));
            _acceptOffer(jobId, provider, optParams);
        } else if (selector == IAgenticCommerce.setBudget.selector) {
            (uint256 amount,) = abi.decode(data, (uint256, bytes));
            _requireOfferPrice(jobId, amount);
        } else if (selector == IAgenticCommerce.fund.selector) {
            _requireFundable(jobId);
        } else if (selector == IAgenticCommerce.submit.selector) {
            if (block.timestamp > submitDeadline(commerce.getJob(jobId).expiredAt)) {
                revert SubmissionClosed();
            }
        }
    }

    function afterAction(uint256 jobId, bytes4 selector, bytes calldata data) external onlyCommerce {
        if (selector == IAgenticCommerce.submit.selector) {
            (bytes32 deliverable,) = abi.decode(data, (bytes32, bytes));
            court.openRound(jobId, deliverable);
        }
    }

    /// @notice Last second at which work for a job with this expiry can be submitted (INV-6).
    function submitDeadline(uint256 expiredAt) public view returns (uint256) {
        return expiredAt > settlementWindow ? expiredAt - settlementWindow : 0;
    }

    function termsOf(uint256 jobId) external view returns (Terms memory) {
        return _terms[jobId];
    }

    function hashOffer(Offer memory offer) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    OFFER_TYPEHASH,
                    offer.jobId,
                    offer.specHash,
                    offer.provider,
                    offer.price,
                    offer.workSeconds,
                    offer.expiresAt
                )
            )
        );
    }

    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == type(IACPHook).interfaceId || super.supportsInterface(interfaceId);
    }

    /// @dev PNW-2 and PNW-3: the provider and price on-chain are the ones the provider signed.
    function _acceptOffer(uint256 jobId, address provider, bytes memory optParams) private {
        if (commerce.getJob(jobId).evaluator != address(court)) revert EvaluatorIsNotCourt();

        (Offer memory offer, bytes memory signature) = abi.decode(optParams, (Offer, bytes));
        if (offer.jobId != jobId) revert OfferForAnotherJob();
        if (offer.provider != provider) revert OfferForAnotherProvider();
        if (block.timestamp > offer.expiresAt) revert OfferExpired();
        if (offer.price == 0 || offer.price > maxBudget) revert OfferPriceOutOfRange();
        if (offer.workSeconds == 0 || offer.workSeconds > type(uint64).max) revert OfferWithoutWorkTime();
        // Job ids can be reassigned by a reorg. The spec hash ties the offer to the task itself.
        string memory specHash = Strings.toHexString(uint256(offer.specHash), 32);
        if (!Strings.equal(commerce.descriptionOf(jobId), specHash)) revert OfferForAnotherSpec();
        if (!SignatureChecker.isValidSignatureNow(provider, hashOffer(offer), signature)) {
            revert InvalidOfferSignature();
        }

        // Both casts are safe: price is at most maxBudget and workSeconds was checked above.
        // forge-lint: disable-next-line(unsafe-typecast)
        _terms[jobId] = Terms({ price: uint128(offer.price), workSeconds: uint64(offer.workSeconds) });
        emit OfferAccepted(jobId, provider, offer.price, offer.workSeconds);
    }

    function _requireOfferPrice(uint256 jobId, uint256 amount) private view {
        uint256 price = _terms[jobId].price;
        if (price == 0) revert NoAcceptedOffer();
        if (amount != price) revert BudgetDiffersFromOffer(amount, price);
    }

    function _requireFundable(uint256 jobId) private view {
        Terms memory terms = _terms[jobId];
        if (terms.price == 0) revert NoAcceptedOffer();
        if (court.prepaidOf(jobId) == 0) revert VerificationNotPrepaid();
        // The provider signed for this much time, so it must still be available.
        if (block.timestamp + terms.workSeconds > submitDeadline(commerce.getJob(jobId).expiredAt)) {
            revert NotEnoughTimeToWork();
        }
    }
}
