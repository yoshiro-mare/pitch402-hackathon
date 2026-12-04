// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title PitchEscrow
/// @notice Escrow for Pitch402 paid reviews. An artist pays USDC for a refundable review. The curator is
///         paid only if the operator confirms acceptance + verified placement before the deadline. A
///         rejection, or no outcome by the deadline, refunds the artist in full.
/// @dev USDC arrives by x402 `exact` (EIP-3009 transferWithAuthorization) straight to this contract with no
///      callback. The operator then calls `open` to allocate part of the unallocated balance to a review.
///      `totalHeld` tracks allocated funds so that `open` and `sweep` can never touch money owed to a review.
///      Transition table:
///        open    : operator           None    -> Pending   (needs unallocated >= amount)
///        release : operator           Pending -> Released  (only while now <= deadline), pays curator
///        reject  : curator | operator Pending -> Refunded  (any time while Pending),     pays artist
///        refund  : anyone             Pending -> Refunded  (only once now > deadline),   pays artist
contract PitchEscrow is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Pending,
        Released,
        Refunded
    }

    enum RefundReason {
        Rejected,
        Expired
    }

    /// @dev Packed into two slots: (artist, amount) and (curator, deadline, status).
    struct Review {
        address artist;
        uint96 amount;
        address curator;
        uint40 deadline;
        Status status;
    }

    /// @notice Longest review window `open` accepts, measured from the open block.
    uint256 public constant MAX_REVIEW_WINDOW = 30 days;

    IERC20 public immutable usdc;
    address public operator;
    /// @notice Sum of `amount` over all Pending reviews.
    uint256 public totalHeld;

    mapping(bytes32 id => Review) private _reviews;

    event ReviewOpened(
        bytes32 indexed id, address indexed artist, address indexed curator, uint96 amount, uint40 deadline
    );
    event ReviewReleased(bytes32 indexed id, address indexed curator, uint96 amount);
    event ReviewRefunded(bytes32 indexed id, address indexed artist, uint96 amount, RefundReason reason);
    event OperatorUpdated(address indexed previousOperator, address indexed newOperator);
    event Swept(address indexed to, uint256 amount);

    error ZeroAddress();
    error ZeroAmount();
    error NotOperator();
    error NotCuratorOrOperator();
    error ReviewExists(bytes32 id);
    error NotPending(bytes32 id);
    error InvalidDeadline();
    error DeadlinePassed(bytes32 id);
    error DeadlineNotPassed(bytes32 id);
    error InsufficientUnallocated(uint256 available, uint256 requested);
    error NothingToSweep();
    error RenounceDisabled();

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator();
        _;
    }

    constructor(IERC20 usdc_, address owner_, address operator_) Ownable(owner_) {
        if (address(usdc_) == address(0) || operator_ == address(0)) revert ZeroAddress();
        usdc = usdc_;
        operator = operator_;
        emit OperatorUpdated(address(0), operator_);
    }

    // ---------------------------------------------------------------- operator

    /// @notice Allocate `amount` of already-received, unallocated USDC to a new review.
    function open(bytes32 id, address artist, address curator, uint96 amount, uint40 deadline)
        external
        nonReentrant
        onlyOperator
    {
        if (_reviews[id].status != Status.None) revert ReviewExists(id);
        if (artist == address(0) || curator == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_REVIEW_WINDOW) {
            revert InvalidDeadline();
        }
        uint256 available = unallocated();
        if (available < amount) revert InsufficientUnallocated(available, amount);

        _reviews[id] =
            Review({artist: artist, amount: amount, curator: curator, deadline: deadline, status: Status.Pending});
        totalHeld += amount;

        emit ReviewOpened(id, artist, curator, amount, deadline);
    }

    /// @notice Pay the curator after acceptance + verified placement. Only up to and including the deadline.
    function release(bytes32 id) external nonReentrant onlyOperator {
        Review storage r = _reviews[id];
        if (r.status != Status.Pending) revert NotPending(id);
        if (block.timestamp > r.deadline) revert DeadlinePassed(id);

        r.status = Status.Released;
        uint96 amount = r.amount;
        address curator = r.curator;
        totalHeld -= amount;

        emit ReviewReleased(id, curator, amount);
        usdc.safeTransfer(curator, amount);
    }

    // ---------------------------------------------------------------- refunds

    /// @notice Curator (or operator on their behalf) declines the review. Artist is refunded in full.
    function reject(bytes32 id) external nonReentrant {
        Review storage r = _reviews[id];
        if (r.status != Status.Pending) revert NotPending(id);
        if (msg.sender != r.curator && msg.sender != operator) revert NotCuratorOrOperator();
        _refund(id, r, RefundReason.Rejected);
    }

    /// @notice Permissionless refund once the deadline has passed with no release.
    function refund(bytes32 id) external nonReentrant {
        Review storage r = _reviews[id];
        if (r.status != Status.Pending) revert NotPending(id);
        if (block.timestamp <= r.deadline) revert DeadlineNotPassed(id);
        _refund(id, r, RefundReason.Expired);
    }

    function _refund(bytes32 id, Review storage r, RefundReason reason) private {
        r.status = Status.Refunded;
        uint96 amount = r.amount;
        address artist = r.artist;
        totalHeld -= amount;

        emit ReviewRefunded(id, artist, amount, reason);
        usdc.safeTransfer(artist, amount);
    }

    // ---------------------------------------------------------------- owner

    function setOperator(address newOperator) external onlyOwner {
        if (newOperator == address(0)) revert ZeroAddress();
        emit OperatorUpdated(operator, newOperator);
        operator = newOperator;
    }

    /// @notice Move stray / unallocated USDC out. Can never touch funds held for Pending reviews.
    function sweep(address to) external nonReentrant onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = unallocated();
        if (amount == 0) revert NothingToSweep();

        emit Swept(to, amount);
        usdc.safeTransfer(to, amount);
    }

    /// @dev Disabled: losing the owner would strand `setOperator` and `sweep`. Use two-step transfer instead.
    function renounceOwnership() public view override onlyOwner {
        revert RenounceDisabled();
    }

    // ---------------------------------------------------------------- views

    function getReview(bytes32 id) external view returns (Review memory) {
        return _reviews[id];
    }

    /// @notice USDC in the contract not allocated to any Pending review.
    function unallocated() public view returns (uint256) {
        uint256 bal = usdc.balanceOf(address(this));
        // bal < totalHeld only if the token itself confiscated funds (e.g. USDC blocklist wipe).
        return bal > totalHeld ? bal - totalHeld : 0;
    }
}
