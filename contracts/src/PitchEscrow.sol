// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title PitchEscrow (v3)
/// @notice Escrow for Pitch402 paid reviews. An artist pays USDC for a REVIEW, not for a placement. The curator
///         is paid for a valid DECISION, accept or reject, recorded by the operator before the deadline. If the
///         review cannot be validly done it is cancelled and the artist is refunded in full; if nobody decides
///         by the deadline, anyone can refund the artist in full.
///         A platform fee (basis points, snapshotted per review at `open`) is taken ONLY on `decide`, for both
///         outcomes. Refunds (cancel or expiry) never pay a fee.
/// @dev USDC arrives by x402 `exact` (EIP-3009 transferWithAuthorization) straight to this contract with no
///      callback. The operator then calls `open` to allocate part of the unallocated balance to a review.
///      `totalHeld` tracks allocated funds so that `open` and `sweep` can never touch money owed to a review.
///      Feedback rules (accept: a note; reject: >= 20 words + fit rating) are validated offchain by the operator;
///      onchain only a non-zero `feedbackHash` commitment is required.
///      Transition table:
///        open   : operator           None    -> Pending   (needs unallocated >= amount)
///        decide : operator           Pending -> Decided   (only while now <= deadline), pays curator - fee
///        cancel : curator | operator Pending -> Refunded  (any time while Pending),     pays artist in full
///        refund : anyone             Pending -> Refunded  (only once now > deadline),   pays artist in full
///      `decide` and `refund` can never both be possible: the deadline second belongs to `decide`.
contract PitchEscrow is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Pending,
        Decided,
        Refunded
    }

    enum RefundReason {
        Cancelled,
        Expired
    }

    /// @dev Packed into two slots: (artist 20B, amount 12B) = 32 bytes and
    ///      (curator 20B, deadline 5B, status 1B, feeBps 2B, accepted 1B) = 29 bytes.
    ///      `feeBps` is the fee rate snapshotted at `open`; later `setFee` calls never change it.
    ///      `accepted` is meaningful only when `status == Decided` (false otherwise).
    struct Review {
        address artist;
        uint96 amount;
        address curator;
        uint40 deadline;
        Status status;
        uint16 feeBps;
        bool accepted;
    }

    /// @notice Contract version, so offchain code can tell deployments apart. v3 = pay-for-review.
    string public constant VERSION = "3";

    /// @notice Longest review window `open` accepts, measured from the open block.
    uint256 public constant MAX_REVIEW_WINDOW = 30 days;
    /// @notice Highest platform fee the owner can set: 20%.
    uint16 public constant MAX_FEE_BPS = 2000;
    uint256 internal constant BPS_DENOMINATOR = 10_000;

    IERC20 public immutable usdc;
    address public operator;
    /// @notice Sum of `amount` over all Pending reviews.
    uint256 public totalHeld;
    /// @notice Platform fee in basis points applied to reviews opened from now on.
    uint16 public feeBps;
    /// @notice Receives the fee on decide. Read at decide time (not snapshotted) so a blocked
    ///         recipient can be replaced without stranding open reviews.
    address public feeRecipient;

    mapping(bytes32 id => Review) private _reviews;

    event ReviewOpened(
        bytes32 indexed id, address indexed artist, address indexed curator, uint96 amount, uint40 deadline
    );
    event ReviewDecided(
        bytes32 indexed id,
        address indexed curator,
        bool indexed accepted,
        bytes32 feedbackHash,
        uint96 curatorAmount,
        uint96 fee
    );
    event ReviewRefunded(bytes32 indexed id, address indexed artist, uint96 amount, RefundReason reason);
    event OperatorUpdated(address indexed previousOperator, address indexed newOperator);
    event Swept(address indexed to, uint256 amount);
    event FeeUpdated(uint16 feeBps, address indexed feeRecipient);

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
    error FeeTooHigh(uint16 feeBps);
    error EmptyFeedback(bytes32 id);

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator();
        _;
    }

    constructor(IERC20 usdc_, address owner_, address operator_, uint16 feeBps_, address feeRecipient_)
        Ownable(owner_)
    {
        if (address(usdc_) == address(0) || operator_ == address(0)) revert ZeroAddress();
        usdc = usdc_;
        operator = operator_;
        emit OperatorUpdated(address(0), operator_);
        _setFee(feeBps_, feeRecipient_);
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

        _reviews[id] = Review({
            artist: artist,
            amount: amount,
            curator: curator,
            deadline: deadline,
            status: Status.Pending,
            feeBps: feeBps,
            accepted: false
        });
        totalHeld += amount;

        emit ReviewOpened(id, artist, curator, amount, deadline);
    }

    /// @notice Record the curator's decision and pay the curator for the review, whether `accepted` or not.
    ///         Only up to and including the deadline. The fee uses the rate snapshotted at `open` and rounds
    ///         down, in the curator's favour.
    /// @param feedbackHash Commitment to the curator's written feedback (validated offchain). Must be non-zero.
    function decide(bytes32 id, bool accepted, bytes32 feedbackHash) external nonReentrant onlyOperator {
        Review storage r = _reviews[id];
        if (r.status != Status.Pending) revert NotPending(id);
        if (block.timestamp > r.deadline) revert DeadlinePassed(id);
        if (feedbackHash == bytes32(0)) revert EmptyFeedback(id);

        r.status = Status.Decided;
        r.accepted = accepted;
        uint96 amount = r.amount;
        address curator = r.curator;
        // amount < 2^96 and feeBps <= MAX_FEE_BPS < BPS_DENOMINATOR, so fee < amount and fits uint96.
        uint96 fee = uint96((uint256(amount) * r.feeBps) / BPS_DENOMINATOR);
        uint96 curatorAmount = amount - fee;
        address recipient = feeRecipient;
        totalHeld -= amount;

        emit ReviewDecided(id, curator, accepted, feedbackHash, curatorAmount, fee);
        if (fee != 0) usdc.safeTransfer(recipient, fee);
        usdc.safeTransfer(curator, curatorAmount);
    }

    // ---------------------------------------------------------------- refunds

    /// @notice Cancel a review that cannot be validly done (curator declines to review at all, track
    ///         unavailable, invalid decision). Curator or operator, any time while Pending. Artist is refunded in
    ///         full; no fee.
    function cancel(bytes32 id) external nonReentrant {
        Review storage r = _reviews[id];
        if (r.status != Status.Pending) revert NotPending(id);
        if (msg.sender != r.curator && msg.sender != operator) revert NotCuratorOrOperator();
        _refund(id, r, RefundReason.Cancelled);
    }

    /// @notice Permissionless refund once the deadline has passed with no decision.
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

    /// @notice Set the fee for reviews opened from now on, and the recipient for all future decisions.
    function setFee(uint16 feeBps_, address feeRecipient_) external onlyOwner {
        _setFee(feeBps_, feeRecipient_);
    }

    function _setFee(uint16 feeBps_, address feeRecipient_) private {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh(feeBps_);
        if (feeRecipient_ == address(0)) revert ZeroAddress();
        feeBps = feeBps_;
        feeRecipient = feeRecipient_;
        emit FeeUpdated(feeBps_, feeRecipient_);
    }

    /// @notice Move stray / unallocated USDC out. Can never touch funds held for Pending reviews.
    function sweep(address to) external nonReentrant onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = unallocated();
        if (amount == 0) revert NothingToSweep();

        emit Swept(to, amount);
        usdc.safeTransfer(to, amount);
    }

    /// @dev Disabled: losing the owner would strand `setOperator`, `setFee` and `sweep`. Use two-step transfer instead.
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
