// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice The slice of Uniswap Permit2's AllowanceTransfer interface the escrow uses.
interface IPermit2 {
    function approve(address token, address spender, uint160 amount, uint48 expiration) external;
    function allowance(address user, address token, address spender)
        external
        view
        returns (uint160 amount, uint48 expiration, uint48 nonce);
}

/// @title PitchEscrow (v4)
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
///
///      v4 adds `decideWithSwap`: the same decision, fee and `ReviewDecided` event as `decide`, but the curator's
///      share is swapped through Uniswap into a token the curator chose. Outcome-check design:
///        - The router calldata is NOT trusted and NOT parsed. It comes from the Uniswap Trading API or is built
///          by the Pitch402 server. The contract only checks outcomes, inside a self-call that reverts as a whole
///          on any failure: USDC leaving the escrow <= curatorAmount, the curator's tokenOut balance rose by
///          >= minOut, and the USDC balance still covers `totalHeld`.
///        - Approvals (direct ERC20 and Permit2) are exactly curatorAmount, granted just in time and reset to
///          zero in the same call. The escrow never holds ETH (no receive/fallback).
///        - If the swap fails for any reason the curator is paid the full curatorAmount in USDC, exactly as in
///          `decide`. A swap can never block, delay or shrink a payout. The fee is always paid in USDC.
///        - Review state is settled (Decided, totalHeld reduced) BEFORE the router is called, and the outer call
///          holds the reentrancy lock, so the router cannot reenter `open`/`decide`/`cancel`/`refund`/`sweep`.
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

    /// @notice Curator payout swap requested by the operator.
    /// @param tokenOut Token the curator receives. address(0) = native ETH. Never USDC.
    /// @param minOut Minimum increase of the curator's tokenOut balance (from a quote minus slippage). Never 0.
    /// @param routerCalldata Opaque calldata for `swapRouter`. Must spend at most curatorAmount USDC from the
    ///        escrow and deliver tokenOut straight to the curator. Not parsed; only outcomes are checked.
    struct PayoutSwap {
        address tokenOut;
        uint256 minOut;
        bytes routerCalldata;
    }

    /// @notice Contract version, so offchain code can tell deployments apart. v3 = pay-for-review,
    ///         v4 = v3 + optional curator payout swapped through Uniswap.
    string public constant VERSION = "4";

    /// @notice Longest review window `open` accepts, measured from the open block.
    uint256 public constant MAX_REVIEW_WINDOW = 30 days;
    /// @notice Highest platform fee the owner can set: 20%.
    uint16 public constant MAX_FEE_BPS = 2000;
    uint256 internal constant BPS_DENOMINATOR = 10_000;
    /// @notice Gas kept back from the swap attempt so the USDC fallback payout can always run.
    uint256 public constant PAYOUT_FALLBACK_GAS = 150_000;
    /// @notice Longest revert reason copied into `PayoutSwapFailed` (bounds return-data griefing).
    uint256 public constant MAX_REASON_BYTES = 256;

    IERC20 public immutable usdc;
    /// @notice Uniswap Permit2. address(0) disables the Permit2 approval path (direct ERC20 approval only).
    address public immutable permit2;
    /// @notice Uniswap router used by `decideWithSwap`. address(0) disables swaps.
    address public swapRouter;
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
    event SwapRouterUpdated(address indexed previousRouter, address indexed newRouter);
    /// @notice Emitted after `ReviewDecided` when the curator's share was swapped. `usdcIn` is the USDC the
    ///         router actually took; any unspent rest of curatorAmount was sent to the curator in USDC.
    event CuratorPaidInToken(
        bytes32 indexed id, address indexed curator, address indexed tokenOut, uint96 usdcIn, uint256 amountOut
    );
    /// @notice Emitted after `ReviewDecided` when the swap failed and the full curatorAmount was paid in USDC.
    event PayoutSwapFailed(bytes32 indexed id, bytes reason);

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
    error SwapsDisabled();
    error InvalidTokenOut();
    error ZeroMinOut();
    error InvalidSwapRouter(address router);
    error OnlySelf();
    error InsufficientGasForSwap();
    error RouterCallFailed(bytes reason);
    error SwapOverspent(uint256 spent, uint256 allowed);
    error SwapOutputTooLow(uint256 received, uint256 minOut);
    error HeldFundsTouched(uint256 balance, uint256 totalHeld);

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator();
        _;
    }

    /// @param swapRouter_ Uniswap router for `decideWithSwap`; address(0) starts with swaps disabled.
    /// @param permit2_ Uniswap Permit2; address(0) disables the Permit2 approval path.
    constructor(
        IERC20 usdc_,
        address owner_,
        address operator_,
        uint16 feeBps_,
        address feeRecipient_,
        address swapRouter_,
        address permit2_
    ) Ownable(owner_) {
        if (address(usdc_) == address(0) || operator_ == address(0)) revert ZeroAddress();
        usdc = usdc_;
        permit2 = permit2_;
        operator = operator_;
        emit OperatorUpdated(address(0), operator_);
        _setFee(feeBps_, feeRecipient_);
        _setSwapRouter(swapRouter_);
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
        (address curator, uint96 curatorAmount) = _settleDecision(id, accepted, feedbackHash);
        usdc.safeTransfer(curator, curatorAmount);
    }

    /// @notice Same as `decide` (same checks, state, fee maths, `ReviewDecided` event, fee paid in USDC), but
    ///         try to pay the curator's share in `s.tokenOut` through `swapRouter`. If the swap fails for any
    ///         reason, the curator is paid the full share in USDC exactly as `decide` would, and
    ///         `PayoutSwapFailed` is emitted. On success `CuratorPaidInToken` is emitted.
    /// @dev Reverts as a whole only on operator errors: swaps disabled, tokenOut == USDC, minOut == 0, or too
    ///      little gas to guarantee the fallback. The calldata is untrusted; see the contract-level notes.
    function decideWithSwap(bytes32 id, bool accepted, bytes32 feedbackHash, PayoutSwap calldata s)
        external
        nonReentrant
        onlyOperator
    {
        if (swapRouter == address(0)) revert SwapsDisabled();
        if (s.tokenOut == address(usdc)) revert InvalidTokenOut();
        if (s.minOut == 0) revert ZeroMinOut();

        (address curator, uint96 curatorAmount) = _settleDecision(id, accepted, feedbackHash);

        uint256 g = gasleft();
        if (g <= PAYOUT_FALLBACK_GAS) revert InsufficientGasForSwap();
        try this.executePayoutSwap{gas: g - PAYOUT_FALLBACK_GAS}(curator, curatorAmount, s) returns (
            uint96 usdcIn, uint256 amountOut
        ) {
            emit CuratorPaidInToken(id, curator, s.tokenOut, usdcIn, amountOut);
        } catch {
            // Bounded copy of the revert data: a bare `catch` does not copy it, so a huge reason cannot burn the
            // gas the fallback needs.
            bytes memory reason;
            assembly ("memory-safe") {
                let len := returndatasize()
                if gt(len, MAX_REASON_BYTES) { len := MAX_REASON_BYTES }
                reason := mload(0x40)
                mstore(reason, len)
                returndatacopy(add(reason, 0x20), 0, len)
                mstore(0x40, and(add(add(reason, 0x3f), len), not(0x1f)))
            }
            emit PayoutSwapFailed(id, reason);
            usdc.safeTransfer(curator, curatorAmount);
        }
    }

    /// @notice Internal step of `decideWithSwap`, external only so it can run as a self-call that reverts as a
    ///         whole. Callable by this contract only.
    /// @dev Not nonReentrant: the outer `decideWithSwap` holds the lock, which is exactly what blocks the router
    ///      from reentering any other entry point. Checks only outcomes, never the calldata.
    /// @return usdcIn USDC the router took (<= curatorAmount). @return amountOut Rise in the curator's tokenOut.
    function executePayoutSwap(address curator, uint96 curatorAmount, PayoutSwap calldata s)
        external
        returns (uint96 usdcIn, uint256 amountOut)
    {
        if (msg.sender != address(this)) revert OnlySelf();
        address router = swapRouter;
        address p2 = permit2;

        uint256 usdcBefore = usdc.balanceOf(address(this));
        uint256 outBefore = _balanceOf(s.tokenOut, curator);

        // Just-in-time approvals of exactly curatorAmount.
        usdc.forceApprove(router, curatorAmount);
        if (p2 != address(0)) {
            usdc.forceApprove(p2, curatorAmount);
            IPermit2(p2).approve(address(usdc), router, uint160(curatorAmount), uint48(block.timestamp));
        }

        (bool ok, bytes memory ret) = router.call(s.routerCalldata);
        if (!ok) revert RouterCallFailed(_truncate(ret));

        // Reset every approval to zero.
        usdc.forceApprove(router, 0);
        if (p2 != address(0)) {
            IPermit2(p2).approve(address(usdc), router, 0, 0);
            usdc.forceApprove(p2, 0);
        }

        uint256 usdcAfter = usdc.balanceOf(address(this));
        uint256 spent = usdcBefore > usdcAfter ? usdcBefore - usdcAfter : 0;
        if (spent > curatorAmount) revert SwapOverspent(spent, curatorAmount);
        usdcIn = uint96(spent);
        if (spent < curatorAmount) usdc.safeTransfer(curator, curatorAmount - spent);

        uint256 outAfter = _balanceOf(s.tokenOut, curator);
        amountOut = outAfter > outBefore ? outAfter - outBefore : 0;
        if (amountOut < s.minOut) revert SwapOutputTooLow(amountOut, s.minOut);

        uint256 bal = usdc.balanceOf(address(this));
        if (bal < totalHeld) revert HeldFundsTouched(bal, totalHeld);
    }

    /// @dev Checks, effects, `ReviewDecided` and the USDC fee transfer shared by `decide` and `decideWithSwap`.
    ///      Leaves only the curator payout to the caller.
    function _settleDecision(bytes32 id, bool accepted, bytes32 feedbackHash)
        private
        returns (address curator, uint96 curatorAmount)
    {
        Review storage r = _reviews[id];
        if (r.status != Status.Pending) revert NotPending(id);
        if (block.timestamp > r.deadline) revert DeadlinePassed(id);
        if (feedbackHash == bytes32(0)) revert EmptyFeedback(id);

        r.status = Status.Decided;
        r.accepted = accepted;
        uint96 amount = r.amount;
        curator = r.curator;
        // amount < 2^96 and feeBps <= MAX_FEE_BPS < BPS_DENOMINATOR, so fee < amount and fits uint96.
        uint96 fee = uint96((uint256(amount) * r.feeBps) / BPS_DENOMINATOR);
        curatorAmount = amount - fee;
        address recipient = feeRecipient;
        totalHeld -= amount;

        emit ReviewDecided(id, curator, accepted, feedbackHash, curatorAmount, fee);
        if (fee != 0) usdc.safeTransfer(recipient, fee);
    }

    function _balanceOf(address token, address account) private view returns (uint256) {
        return token == address(0) ? account.balance : IERC20(token).balanceOf(account);
    }

    function _truncate(bytes memory b) private pure returns (bytes memory) {
        if (b.length > MAX_REASON_BYTES) {
            assembly ("memory-safe") {
                mstore(b, MAX_REASON_BYTES)
            }
        }
        return b;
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

    /// @notice Set the Uniswap router used by `decideWithSwap`. address(0) disables swaps; `decide` is unaffected.
    function setSwapRouter(address newRouter) external onlyOwner {
        _setSwapRouter(newRouter);
    }

    function _setSwapRouter(address newRouter) private {
        // The router must never be a contract whose calls from the escrow move or approve funds directly.
        if (
            newRouter == address(usdc) || newRouter == address(this)
                || (newRouter != address(0) && newRouter == permit2)
        ) {
            revert InvalidSwapRouter(newRouter);
        }
        emit SwapRouterUpdated(swapRouter, newRouter);
        swapRouter = newRouter;
    }

    /// @notice Move stray / unallocated USDC out. Can never touch funds held for Pending reviews.
    function sweep(address to) external nonReentrant onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        uint256 amount = unallocated();
        if (amount == 0) revert NothingToSweep();

        emit Swept(to, amount);
        usdc.safeTransfer(to, amount);
    }

    /// @dev Disabled: losing the owner would strand `setOperator`, `setFee`, `setSwapRouter` and `sweep`. Use two-step transfer instead.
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
