// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {PitchEscrow} from "../src/PitchEscrow.sol";
import {MockUSDC, ReentrantToken, BlocklistUSDC} from "./mocks/MockUSDC.sol";

contract PitchEscrowTest is Test {
    PitchEscrow internal escrow;
    MockUSDC internal usdc;

    address internal owner = makeAddr("owner");
    address internal operator = makeAddr("operator");
    address internal artist = makeAddr("artist");
    address internal curator = makeAddr("curator");
    address internal stranger = makeAddr("stranger");
    address internal feeRecipient = makeAddr("feeRecipient");

    bytes32 internal constant ID = keccak256("submission-1");
    bytes32 internal constant FEEDBACK = keccak256("feedback: strong hook, mix is muddy in the low end");
    uint96 internal constant AMOUNT = 5_000_000; // 5 USDC
    uint16 internal constant FEE_BPS = 1000; // 10%
    uint96 internal constant FEE = 500_000; // 10% of AMOUNT
    uint96 internal constant CURATOR_NET = AMOUNT - FEE;
    uint40 internal deadline;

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
    event ReviewRefunded(bytes32 indexed id, address indexed artist, uint96 amount, PitchEscrow.RefundReason reason);
    event OperatorUpdated(address indexed previousOperator, address indexed newOperator);
    event Swept(address indexed to, uint256 amount);
    event FeeUpdated(uint16 feeBps, address indexed feeRecipient);

    function setUp() public {
        vm.warp(1_750_000_000);
        usdc = new MockUSDC();
        escrow = new PitchEscrow(IERC20(address(usdc)), owner, operator, FEE_BPS, feeRecipient, address(0), address(0));
        deadline = uint40(block.timestamp + 72 hours);
    }

    // ---------------------------------------------------------------- helpers

    /// @dev Simulates x402 settlement: USDC lands on the contract with no callback.
    function _pay(uint256 amount) internal {
        usdc.mint(address(escrow), amount);
    }

    function _openDefault() internal {
        _pay(AMOUNT);
        vm.prank(operator);
        escrow.open(ID, artist, curator, AMOUNT, deadline);
    }

    function _status(bytes32 id) internal view returns (PitchEscrow.Status) {
        return escrow.getReview(id).status;
    }

    function _setFee(uint16 bps, address recipient) internal {
        vm.prank(owner);
        escrow.setFee(bps, recipient);
    }

    function _openAmount(bytes32 id, uint96 amount) internal {
        _pay(amount);
        vm.prank(operator);
        escrow.open(id, artist, curator, amount, deadline);
    }

    function _decide(bytes32 id, bool accepted) internal {
        vm.prank(operator);
        escrow.decide(id, accepted, FEEDBACK);
    }

    // ---------------------------------------------------------------- constructor

    function test_constructor_setsState() public view {
        assertEq(address(escrow.usdc()), address(usdc));
        assertEq(escrow.owner(), owner);
        assertEq(escrow.operator(), operator);
        assertEq(escrow.totalHeld(), 0);
        assertEq(usdc.decimals(), 6);
        assertEq(escrow.feeBps(), FEE_BPS);
        assertEq(escrow.feeRecipient(), feeRecipient);
        assertEq(escrow.MAX_FEE_BPS(), 2000);
        assertEq(escrow.MAX_REVIEW_WINDOW(), 30 days);
    }

    function test_version_isFour() public view {
        assertEq(escrow.VERSION(), "4");
    }

    /// @dev Pins the enum numeric values the server and indexers decode.
    function test_enumNumericValues() public pure {
        assertEq(uint8(PitchEscrow.Status.None), 0);
        assertEq(uint8(PitchEscrow.Status.Pending), 1);
        assertEq(uint8(PitchEscrow.Status.Decided), 2);
        assertEq(uint8(PitchEscrow.Status.Refunded), 3);
        assertEq(uint8(PitchEscrow.RefundReason.Cancelled), 0);
        assertEq(uint8(PitchEscrow.RefundReason.Expired), 1);
    }

    function test_constructor_emitsFeeUpdated() public {
        vm.expectEmit();
        emit FeeUpdated(FEE_BPS, feeRecipient);
        new PitchEscrow(IERC20(address(usdc)), owner, operator, FEE_BPS, feeRecipient, address(0), address(0));
    }

    function test_constructor_acceptsMaxFee() public {
        PitchEscrow e =
            new PitchEscrow(IERC20(address(usdc)), owner, operator, 2000, feeRecipient, address(0), address(0));
        assertEq(e.feeBps(), 2000);
    }

    function test_constructor_revertsAboveMaxFee() public {
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.FeeTooHigh.selector, uint16(2001)));
        new PitchEscrow(IERC20(address(usdc)), owner, operator, 2001, feeRecipient, address(0), address(0));
    }

    function test_constructor_revertsOnZeroFeeRecipient() public {
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        new PitchEscrow(IERC20(address(usdc)), owner, operator, FEE_BPS, address(0), address(0), address(0));
    }

    function test_constructor_revertsOnZeroUsdc() public {
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        new PitchEscrow(IERC20(address(0)), owner, operator, FEE_BPS, feeRecipient, address(0), address(0));
    }

    function test_constructor_revertsOnZeroOperator() public {
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        new PitchEscrow(IERC20(address(usdc)), owner, address(0), FEE_BPS, feeRecipient, address(0), address(0));
    }

    function test_constructor_revertsOnZeroOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new PitchEscrow(IERC20(address(usdc)), address(0), operator, FEE_BPS, feeRecipient, address(0), address(0));
    }

    // ---------------------------------------------------------------- open

    function test_open_happyPath() public {
        _pay(AMOUNT);
        vm.expectEmit(address(escrow));
        emit ReviewOpened(ID, artist, curator, AMOUNT, deadline);
        vm.prank(operator);
        escrow.open(ID, artist, curator, AMOUNT, deadline);

        PitchEscrow.Review memory r = escrow.getReview(ID);
        assertEq(r.artist, artist);
        assertEq(r.curator, curator);
        assertEq(r.amount, AMOUNT);
        assertEq(r.deadline, deadline);
        assertEq(uint8(r.status), uint8(PitchEscrow.Status.Pending));
        assertEq(r.feeBps, FEE_BPS);
        assertFalse(r.accepted);
        assertEq(escrow.totalHeld(), AMOUNT);
        assertEq(escrow.unallocated(), 0);
    }

    function test_open_revertsForNonOperator() public {
        _pay(AMOUNT);
        address[3] memory callers = [owner, stranger, curator];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(PitchEscrow.NotOperator.selector);
            escrow.open(ID, artist, curator, AMOUNT, deadline);
        }
    }

    function test_open_revertsOnDoubleOpen() public {
        _openDefault();
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.ReviewExists.selector, ID));
        escrow.open(ID, artist, curator, AMOUNT, deadline);
    }

    function test_open_revertsOnReuseOfDecidedId() public {
        _openDefault();
        _decide(ID, true);
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.ReviewExists.selector, ID));
        escrow.open(ID, artist, curator, AMOUNT, deadline);
    }

    function test_open_revertsOnReuseOfRefundedId() public {
        _openDefault();
        vm.prank(curator);
        escrow.cancel(ID);
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.ReviewExists.selector, ID));
        escrow.open(ID, artist, curator, AMOUNT, deadline);
    }

    function test_open_revertsOnZeroArtist() public {
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        escrow.open(ID, address(0), curator, AMOUNT, deadline);
    }

    function test_open_revertsOnZeroCurator() public {
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        escrow.open(ID, artist, address(0), AMOUNT, deadline);
    }

    function test_open_revertsOnZeroAmount() public {
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.ZeroAmount.selector);
        escrow.open(ID, artist, curator, 0, deadline);
    }

    function test_open_revertsOnDeadlineNow() public {
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.InvalidDeadline.selector);
        escrow.open(ID, artist, curator, AMOUNT, uint40(block.timestamp));
    }

    function test_open_revertsOnDeadlineInPast() public {
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.InvalidDeadline.selector);
        escrow.open(ID, artist, curator, AMOUNT, uint40(block.timestamp - 1));
    }

    function test_open_deadlineWindowBoundaries() public {
        _pay(uint256(AMOUNT) * 2);
        // now + 1: nearest valid
        vm.prank(operator);
        escrow.open(keccak256("a"), artist, curator, AMOUNT, uint40(block.timestamp + 1));
        // exactly now + 30 days: valid
        vm.prank(operator);
        escrow.open(keccak256("b"), artist, curator, AMOUNT, uint40(block.timestamp + 30 days));
        // now + 30 days + 1: invalid
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.InvalidDeadline.selector);
        escrow.open(keccak256("c"), artist, curator, AMOUNT, uint40(block.timestamp + 30 days + 1));
    }

    function test_open_revertsBeyondUnallocated() public {
        _pay(AMOUNT - 1);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.InsufficientUnallocated.selector, AMOUNT - 1, AMOUNT));
        escrow.open(ID, artist, curator, AMOUNT, deadline);
    }

    function test_open_cannotReuseHeldFunds() public {
        _openDefault();
        // Balance is AMOUNT but all of it is held: a second review with no new payment must fail.
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.InsufficientUnallocated.selector, 0, AMOUNT));
        escrow.open(keccak256("second"), artist, curator, AMOUNT, deadline);
        // After a fresh payment it works.
        _pay(AMOUNT);
        vm.prank(operator);
        escrow.open(keccak256("second"), artist, curator, AMOUNT, deadline);
        assertEq(escrow.totalHeld(), uint256(AMOUNT) * 2);
    }

    // ---------------------------------------------------------------- decide

    function test_decide_acceptPaysCuratorMinusFee() public {
        _openDefault();
        vm.expectEmit(address(escrow));
        emit ReviewDecided(ID, curator, true, FEEDBACK, CURATOR_NET, FEE);
        vm.prank(operator);
        escrow.decide(ID, true, FEEDBACK);

        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
        assertEq(usdc.balanceOf(artist), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalHeld(), 0);
        PitchEscrow.Review memory r = escrow.getReview(ID);
        assertEq(uint8(r.status), uint8(PitchEscrow.Status.Decided));
        assertTrue(r.accepted);
    }

    /// @dev Pay-for-review: a rejection pays the curator exactly like an acceptance.
    function test_decide_rejectPaysCuratorMinusFee() public {
        _openDefault();
        vm.expectEmit(address(escrow));
        emit ReviewDecided(ID, curator, false, FEEDBACK, CURATOR_NET, FEE);
        vm.prank(operator);
        escrow.decide(ID, false, FEEDBACK);

        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
        assertEq(usdc.balanceOf(artist), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalHeld(), 0);
        PitchEscrow.Review memory r = escrow.getReview(ID);
        assertEq(uint8(r.status), uint8(PitchEscrow.Status.Decided));
        assertFalse(r.accepted);
    }

    /// @dev Deciding leaves every other field of the review untouched.
    function test_decide_preservesReviewFields() public {
        _openDefault();
        _decide(ID, true);
        PitchEscrow.Review memory r = escrow.getReview(ID);
        assertEq(r.artist, artist);
        assertEq(r.curator, curator);
        assertEq(r.amount, AMOUNT);
        assertEq(r.deadline, deadline);
        assertEq(r.feeBps, FEE_BPS);
    }

    function test_decide_revertsOnZeroFeedbackHash() public {
        _openDefault();
        for (uint256 i; i < 2; ++i) {
            vm.prank(operator);
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.EmptyFeedback.selector, ID));
            escrow.decide(ID, i == 0, bytes32(0));
        }
        assertEq(uint8(_status(ID)), uint8(PitchEscrow.Status.Pending));
        assertEq(escrow.totalHeld(), AMOUNT);
        assertEq(usdc.balanceOf(curator), 0);
    }

    function test_decide_atExactDeadline() public {
        _openDefault();
        vm.warp(deadline);
        _decide(ID, false);
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
    }

    function test_decide_revertsAtDeadlinePlusOne() public {
        _openDefault();
        vm.warp(uint256(deadline) + 1);
        for (uint256 i; i < 2; ++i) {
            vm.prank(operator);
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlinePassed.selector, ID));
            escrow.decide(ID, i == 0, FEEDBACK);
        }
    }

    function test_decide_revertsForNonOperator() public {
        _openDefault();
        address[5] memory callers = [owner, curator, artist, stranger, feeRecipient];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(PitchEscrow.NotOperator.selector);
            escrow.decide(ID, true, FEEDBACK);
        }
    }

    function test_decide_revertsOnUnknownId() public {
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.decide(ID, true, FEEDBACK);
    }

    function test_decide_revertsOnDoubleDecide() public {
        _openDefault();
        _decide(ID, true);
        // Neither the same nor the opposite outcome can be recorded twice.
        for (uint256 i; i < 2; ++i) {
            vm.prank(operator);
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
            escrow.decide(ID, i == 0, FEEDBACK);
        }
        assertTrue(escrow.getReview(ID).accepted);
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
    }

    function test_decide_revertsAfterCancel() public {
        _openDefault();
        vm.prank(curator);
        escrow.cancel(ID);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.decide(ID, true, FEEDBACK);
    }

    function test_decide_revertsAfterRefund() public {
        _openDefault();
        vm.warp(uint256(deadline) + 1);
        escrow.refund(ID);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.decide(ID, true, FEEDBACK);
    }

    // ---------------------------------------------------------------- cancel

    function test_cancel_byCurator() public {
        _openDefault();
        vm.expectEmit(address(escrow));
        emit ReviewRefunded(ID, artist, AMOUNT, PitchEscrow.RefundReason.Cancelled);
        vm.prank(curator);
        escrow.cancel(ID);

        assertEq(usdc.balanceOf(artist), AMOUNT);
        assertEq(usdc.balanceOf(curator), 0);
        assertEq(usdc.balanceOf(feeRecipient), 0);
        assertEq(escrow.totalHeld(), 0);
        assertEq(uint8(_status(ID)), uint8(PitchEscrow.Status.Refunded));
        assertFalse(escrow.getReview(ID).accepted);
    }

    function test_cancel_byOperator() public {
        _openDefault();
        vm.expectEmit(address(escrow));
        emit ReviewRefunded(ID, artist, AMOUNT, PitchEscrow.RefundReason.Cancelled);
        vm.prank(operator);
        escrow.cancel(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
        assertEq(usdc.balanceOf(feeRecipient), 0);
        assertEq(uint8(_status(ID)), uint8(PitchEscrow.Status.Refunded));
    }

    /// @dev Cancel is allowed any time while Pending, including after the deadline (reason stays Cancelled).
    function test_cancel_afterDeadlineStillRefundsArtist() public {
        _openDefault();
        vm.warp(uint256(deadline) + 1 days);
        vm.expectEmit(address(escrow));
        emit ReviewRefunded(ID, artist, AMOUNT, PitchEscrow.RefundReason.Cancelled);
        vm.prank(curator);
        escrow.cancel(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
    }

    function test_cancel_revertsForOthers() public {
        _openDefault();
        address[4] memory callers = [owner, artist, stranger, feeRecipient];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(PitchEscrow.NotCuratorOrOperator.selector);
            escrow.cancel(ID);
        }
        assertEq(uint8(_status(ID)), uint8(PitchEscrow.Status.Pending));
    }

    function test_cancel_revertsForOtherReviewsCurator() public {
        _openDefault();
        address otherCurator = makeAddr("otherCurator");
        _pay(AMOUNT);
        vm.prank(operator);
        escrow.open(keccak256("other"), artist, otherCurator, AMOUNT, deadline);

        vm.prank(otherCurator);
        vm.expectRevert(PitchEscrow.NotCuratorOrOperator.selector);
        escrow.cancel(ID);
    }

    function test_cancel_revertsOnDoubleCancel() public {
        _openDefault();
        vm.prank(curator);
        escrow.cancel(ID);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.cancel(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
    }

    function test_cancel_revertsAfterDecide() public {
        _openDefault();
        _decide(ID, false);
        vm.prank(curator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.cancel(ID);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.cancel(ID);
    }

    function test_cancel_revertsAfterRefund() public {
        _openDefault();
        vm.warp(uint256(deadline) + 1);
        escrow.refund(ID);
        vm.prank(curator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.cancel(ID);
    }

    function test_cancel_revertsOnUnknownId() public {
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.cancel(ID);
    }

    // ---------------------------------------------------------------- refund

    function test_refund_permissionlessAfterDeadline() public {
        _openDefault();
        vm.warp(uint256(deadline) + 1);
        vm.expectEmit(address(escrow));
        emit ReviewRefunded(ID, artist, AMOUNT, PitchEscrow.RefundReason.Expired);
        vm.prank(stranger);
        escrow.refund(ID);

        assertEq(usdc.balanceOf(artist), AMOUNT);
        assertEq(usdc.balanceOf(stranger), 0);
        assertEq(escrow.totalHeld(), 0);
        assertEq(uint8(_status(ID)), uint8(PitchEscrow.Status.Refunded));
    }

    function test_refund_revertsAtExactDeadline() public {
        _openDefault();
        vm.warp(deadline);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlineNotPassed.selector, ID));
        escrow.refund(ID);
    }

    function test_refund_revertsBeforeDeadline() public {
        _openDefault();
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlineNotPassed.selector, ID));
        escrow.refund(ID);
    }

    function test_refund_revertsOnDoubleRefund() public {
        _openDefault();
        vm.warp(uint256(deadline) + 1);
        escrow.refund(ID);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.refund(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
    }

    function test_refund_revertsAfterDecide() public {
        _openDefault();
        _decide(ID, false);
        vm.warp(uint256(deadline) + 1);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.refund(ID);
        assertEq(usdc.balanceOf(artist), 0);
    }

    function test_refund_revertsAfterCancel() public {
        _openDefault();
        vm.prank(curator);
        escrow.cancel(ID);
        vm.warp(uint256(deadline) + 1);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.refund(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
    }

    function test_refund_revertsOnUnknownId() public {
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.refund(ID);
    }

    /// @dev Decide and refund windows never overlap: at every instant exactly one of them is possible.
    function test_decideAndRefundWindowsAreDisjoint() public {
        _openDefault();
        uint256 snap = vm.snapshotState();

        vm.warp(deadline);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlineNotPassed.selector, ID));
        escrow.refund(ID);
        _decide(ID, false); // ok

        vm.revertToState(snap);
        vm.warp(uint256(deadline) + 1);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlinePassed.selector, ID));
        escrow.decide(ID, true, FEEDBACK);
        escrow.refund(ID); // ok
    }

    // ---------------------------------------------------------------- setOperator

    function test_setOperator() public {
        address next = makeAddr("nextOperator");
        vm.expectEmit(address(escrow));
        emit OperatorUpdated(operator, next);
        vm.prank(owner);
        escrow.setOperator(next);
        assertEq(escrow.operator(), next);

        // old operator loses power, new one gains it
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.NotOperator.selector);
        escrow.open(ID, artist, curator, AMOUNT, deadline);
        vm.prank(next);
        escrow.open(ID, artist, curator, AMOUNT, deadline);

        vm.prank(operator);
        vm.expectRevert(PitchEscrow.NotOperator.selector);
        escrow.decide(ID, true, FEEDBACK);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.NotCuratorOrOperator.selector);
        escrow.cancel(ID);
        vm.prank(next);
        escrow.decide(ID, true, FEEDBACK);
    }

    function test_setOperator_revertsForNonOwner() public {
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        escrow.setOperator(stranger);
    }

    function test_setOperator_revertsOnZero() public {
        vm.prank(owner);
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        escrow.setOperator(address(0));
    }

    // ---------------------------------------------------------------- ownership

    function test_ownership_twoStep() public {
        address next = makeAddr("nextOwner");
        vm.prank(owner);
        escrow.transferOwnership(next);
        assertEq(escrow.owner(), owner);
        assertEq(escrow.pendingOwner(), next);
        vm.prank(next);
        escrow.acceptOwnership();
        assertEq(escrow.owner(), next);
    }

    function test_renounceOwnership_disabled() public {
        vm.prank(owner);
        vm.expectRevert(PitchEscrow.RenounceDisabled.selector);
        escrow.renounceOwnership();
        assertEq(escrow.owner(), owner);
    }

    // ---------------------------------------------------------------- sweep

    function test_sweep_onlyUnallocated() public {
        _openDefault();
        _pay(1_234_567); // stray funds
        address treasury = makeAddr("treasury");

        vm.expectEmit(address(escrow));
        emit Swept(treasury, 1_234_567);
        vm.prank(owner);
        escrow.sweep(treasury);

        assertEq(usdc.balanceOf(treasury), 1_234_567);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
        assertEq(escrow.totalHeld(), AMOUNT);

        // held funds still pay out
        _decide(ID, false);
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
    }

    function test_sweep_revertsWhenEverythingHeld() public {
        _openDefault();
        vm.prank(owner);
        vm.expectRevert(PitchEscrow.NothingToSweep.selector);
        escrow.sweep(owner);
    }

    function test_sweep_revertsForNonOwner() public {
        _pay(AMOUNT);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        escrow.sweep(operator);
    }

    function test_sweep_revertsOnZeroTo() public {
        _pay(AMOUNT);
        vm.prank(owner);
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        escrow.sweep(address(0));
    }

    // ---------------------------------------------------------------- views

    function test_getReview_unknownIsEmpty() public view {
        PitchEscrow.Review memory r = escrow.getReview(ID);
        assertEq(r.artist, address(0));
        assertEq(r.amount, 0);
        assertEq(uint8(r.status), uint8(PitchEscrow.Status.None));
        assertFalse(r.accepted);
    }

    function test_unallocated_tracksBalanceMinusHeld() public {
        assertEq(escrow.unallocated(), 0);
        _pay(10_000_000);
        assertEq(escrow.unallocated(), 10_000_000);
        vm.prank(operator);
        escrow.open(ID, artist, curator, AMOUNT, deadline);
        assertEq(escrow.unallocated(), 10_000_000 - AMOUNT);
    }

    // ---------------------------------------------------------------- fee: decide math

    function test_decide_zeroFeePaysCuratorInFullAndSkipsFeeTransfer() public {
        _setFee(0, feeRecipient);
        // No fee transfer of zero for either outcome, across the whole test.
        vm.expectCall(address(usdc), abi.encodeCall(IERC20.transfer, (feeRecipient, 0)), 0);
        for (uint256 i; i < 2; ++i) {
            bytes32 id = keccak256(abi.encode("zero-fee", i));
            bool accepted = i == 0;
            _openAmount(id, AMOUNT);
            assertEq(escrow.getReview(id).feeBps, 0);

            uint256 c0 = usdc.balanceOf(curator);
            vm.expectEmit(address(escrow));
            emit ReviewDecided(id, curator, accepted, FEEDBACK, AMOUNT, 0);
            _decide(id, accepted);
            assertEq(usdc.balanceOf(curator) - c0, AMOUNT);
        }
        assertEq(usdc.balanceOf(feeRecipient), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_decide_tenPercentFee() public {
        _openAmount(ID, 1_000_000); // 1 USDC
        vm.expectEmit(address(escrow));
        emit ReviewDecided(ID, curator, false, FEEDBACK, 900_000, 100_000);
        _decide(ID, false);
        assertEq(usdc.balanceOf(curator), 900_000);
        assertEq(usdc.balanceOf(feeRecipient), 100_000);
    }

    function test_decide_maxFee() public {
        _setFee(2000, feeRecipient);
        for (uint256 i; i < 2; ++i) {
            bytes32 id = keccak256(abi.encode("max-fee", i));
            bool accepted = i == 0;
            _openAmount(id, AMOUNT);
            vm.expectEmit(address(escrow));
            emit ReviewDecided(id, curator, accepted, FEEDBACK, 4_000_000, 1_000_000);
            _decide(id, accepted);
        }
        assertEq(usdc.balanceOf(curator), 8_000_000);
        assertEq(usdc.balanceOf(feeRecipient), 2_000_000);
    }

    /// @dev Tiny amounts round the fee DOWN, so the curator keeps the dust.
    function test_decide_oddAmountsRoundInCuratorsFavour() public {
        uint96[6] memory amounts = [uint96(1), 3, 9, 10, 19, 4_999_999];
        uint96[6] memory feesAt10 = [uint96(0), 0, 0, 1, 1, 499_999];
        uint96[6] memory feesAt20 = [uint96(0), 0, 1, 2, 3, 999_999];
        for (uint256 i; i < amounts.length; ++i) {
            bytes32 a = keccak256(abi.encode("ten", i));
            _openAmount(a, amounts[i]);
            uint256 c0 = usdc.balanceOf(curator);
            uint256 f0 = usdc.balanceOf(feeRecipient);
            _decide(a, i % 2 == 0);
            assertEq(usdc.balanceOf(feeRecipient) - f0, feesAt10[i], "fee @1000");
            assertEq(usdc.balanceOf(curator) - c0, amounts[i] - feesAt10[i], "curator @1000");
        }
        _setFee(2000, feeRecipient);
        for (uint256 i; i < amounts.length; ++i) {
            bytes32 a = keccak256(abi.encode("twenty", i));
            _openAmount(a, amounts[i]);
            uint256 c0 = usdc.balanceOf(curator);
            uint256 f0 = usdc.balanceOf(feeRecipient);
            _decide(a, i % 2 == 1);
            assertEq(usdc.balanceOf(feeRecipient) - f0, feesAt20[i], "fee @2000");
            assertEq(usdc.balanceOf(curator) - c0, amounts[i] - feesAt20[i], "curator @2000");
        }
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalHeld(), 0);
    }

    function test_decide_maxUint96AmountDoesNotOverflow() public {
        _setFee(2000, feeRecipient);
        uint96 amount = type(uint96).max;
        _openAmount(ID, amount);
        _decide(ID, false);
        uint256 fee = (uint256(amount) * 2000) / 10_000;
        assertEq(usdc.balanceOf(feeRecipient), fee);
        assertEq(usdc.balanceOf(curator), uint256(amount) - fee);
    }

    // ---------------------------------------------------------------- fee: snapshot

    function test_feeSnapshot_raiseAfterOpenDoesNotChangePayout() public {
        _openDefault(); // snapshotted at 1000
        _setFee(2000, feeRecipient);
        assertEq(escrow.getReview(ID).feeBps, FEE_BPS);

        _decide(ID, true);
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
    }

    function test_feeSnapshot_lowerAfterOpenDoesNotChangePayout() public {
        _openDefault(); // snapshotted at 1000
        _setFee(0, feeRecipient);
        _decide(ID, false);
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
    }

    function test_feeSnapshot_newRateAppliesOnlyToNewReviews() public {
        _openDefault(); // 1000
        _setFee(2000, feeRecipient);
        bytes32 id2 = keccak256("submission-2");
        _openAmount(id2, AMOUNT); // 2000
        assertEq(escrow.getReview(ID).feeBps, 1000);
        assertEq(escrow.getReview(id2).feeBps, 2000);

        _decide(ID, true);
        _decide(id2, false);
        assertEq(usdc.balanceOf(feeRecipient), FEE + 1_000_000);
        assertEq(usdc.balanceOf(curator), CURATOR_NET + 4_000_000);
    }

    /// @dev Recipient is read at decide time (rate is not): fee goes to whoever is recipient then.
    function test_feeRecipient_readAtDecide() public {
        _openDefault();
        address next = makeAddr("nextFeeRecipient");
        _setFee(2000, next);
        _decide(ID, false);
        assertEq(usdc.balanceOf(next), FEE); // still the 10% snapshot
        assertEq(usdc.balanceOf(feeRecipient), 0);
    }

    /// @dev A USDC-blocklisted fee recipient blocks decide until the owner rotates it; funds are never stranded.
    function test_feeRecipient_blockedCanBeRotated() public {
        BlocklistUSDC bl = new BlocklistUSDC();
        PitchEscrow e =
            new PitchEscrow(IERC20(address(bl)), owner, operator, FEE_BPS, feeRecipient, address(0), address(0));
        bl.mint(address(e), AMOUNT);
        vm.prank(operator);
        e.open(ID, artist, curator, AMOUNT, deadline);

        bl.setBlocked(feeRecipient, true);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(BlocklistUSDC.Blocked.selector, feeRecipient));
        e.decide(ID, true, FEEDBACK);
        assertEq(uint8(e.getReview(ID).status), uint8(PitchEscrow.Status.Pending));
        assertFalse(e.getReview(ID).accepted);
        assertEq(e.totalHeld(), AMOUNT);

        address next = makeAddr("nextFeeRecipient");
        vm.prank(owner);
        e.setFee(FEE_BPS, next);
        vm.prank(operator);
        e.decide(ID, true, FEEDBACK);
        assertEq(bl.balanceOf(next), FEE);
        assertEq(bl.balanceOf(curator), CURATOR_NET);
    }

    /// @dev A blocklisted curator blocks decide; the review can still be cancelled (artist refunded) or expire.
    function test_curatorBlocked_reviewCanStillBeCancelled() public {
        BlocklistUSDC bl = new BlocklistUSDC();
        PitchEscrow e =
            new PitchEscrow(IERC20(address(bl)), owner, operator, FEE_BPS, feeRecipient, address(0), address(0));
        bl.mint(address(e), AMOUNT);
        vm.prank(operator);
        e.open(ID, artist, curator, AMOUNT, deadline);

        bl.setBlocked(curator, true);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(BlocklistUSDC.Blocked.selector, curator));
        e.decide(ID, false, FEEDBACK);

        vm.prank(operator);
        e.cancel(ID);
        assertEq(bl.balanceOf(artist), AMOUNT);
        assertEq(bl.balanceOf(feeRecipient), 0);
        assertEq(e.totalHeld(), 0);
    }

    // ---------------------------------------------------------------- fee: no fee on refunds

    function test_cancel_byCuratorPaysNoFee() public {
        _openDefault();
        vm.expectCall(address(usdc), abi.encodeCall(IERC20.transfer, (feeRecipient, 0)), 0);
        vm.prank(curator);
        escrow.cancel(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
        assertEq(usdc.balanceOf(feeRecipient), 0);
        assertEq(usdc.balanceOf(curator), 0);
    }

    function test_cancel_byOperatorPaysNoFee() public {
        _setFee(2000, feeRecipient);
        _openDefault();
        vm.prank(operator);
        escrow.cancel(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
        assertEq(usdc.balanceOf(feeRecipient), 0);
    }

    function test_refund_expiredPaysNoFee() public {
        _setFee(2000, feeRecipient);
        _openDefault();
        vm.warp(uint256(deadline) + 1);
        vm.expectCall(address(usdc), abi.encodeCall(IERC20.transfer, (feeRecipient, 0)), 0);
        vm.prank(stranger);
        escrow.refund(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
        assertEq(usdc.balanceOf(feeRecipient), 0);
    }

    // ---------------------------------------------------------------- setFee

    function test_setFee() public {
        address next = makeAddr("nextFeeRecipient");
        vm.expectEmit(address(escrow));
        emit FeeUpdated(1500, next);
        _setFee(1500, next);
        assertEq(escrow.feeBps(), 1500);
        assertEq(escrow.feeRecipient(), next);
    }

    function test_setFee_boundaries() public {
        _setFee(0, feeRecipient);
        assertEq(escrow.feeBps(), 0);
        _setFee(1999, feeRecipient);
        assertEq(escrow.feeBps(), 1999);
        _setFee(2000, feeRecipient); // exact limit
        assertEq(escrow.feeBps(), 2000);

        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.FeeTooHigh.selector, uint16(2001)));
        escrow.setFee(2001, feeRecipient);
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.FeeTooHigh.selector, type(uint16).max));
        escrow.setFee(type(uint16).max, feeRecipient);
        assertEq(escrow.feeBps(), 2000);
    }

    function test_setFee_revertsOnZeroRecipient() public {
        vm.prank(owner);
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        escrow.setFee(FEE_BPS, address(0));
        assertEq(escrow.feeRecipient(), feeRecipient);
    }

    function test_setFee_revertsForNonOwner() public {
        address[4] memory callers = [operator, curator, feeRecipient, stranger];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, callers[i]));
            escrow.setFee(0, callers[i]);
        }
        assertEq(escrow.feeBps(), FEE_BPS);
        assertEq(escrow.feeRecipient(), feeRecipient);
    }

    function test_setFee_pendingOwnerCannotSetUntilAccepted() public {
        address next = makeAddr("nextOwner");
        vm.prank(owner);
        escrow.transferOwnership(next);
        vm.prank(next);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, next));
        escrow.setFee(0, next);
        vm.prank(next);
        escrow.acceptOwnership();
        vm.prank(next);
        escrow.setFee(0, next);
        assertEq(escrow.feeRecipient(), next);
    }

    // ---------------------------------------------------------------- reentrancy

    function _evilEscrowWithTwoReviews() internal returns (ReentrantToken evil, PitchEscrow e) {
        evil = new ReentrantToken();
        e = new PitchEscrow(IERC20(address(evil)), owner, operator, FEE_BPS, feeRecipient, address(0), address(0));
        evil.mint(address(e), uint256(AMOUNT) * 2);
        vm.startPrank(operator);
        e.open(keccak256("a"), artist, curator, AMOUNT, deadline);
        e.open(keccak256("b"), artist, curator, AMOUNT, deadline);
        vm.stopPrank();
    }

    function _assertReentryBlocked(ReentrantToken evil, PitchEscrow e) internal view {
        assertFalse(evil.reentered());
        assertEq(bytes4(evil.revertData()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(uint8(e.getReview(keccak256("b")).status), uint8(PitchEscrow.Status.Pending));
        assertEq(e.totalHeld(), AMOUNT);
    }

    function test_reentrancy_blockedDuringRefund() public {
        (ReentrantToken evil, PitchEscrow e) = _evilEscrowWithTwoReviews();
        vm.warp(uint256(deadline) + 1);

        // During the transfer for "a", the token tries to refund "b" re-entrantly.
        evil.arm(address(e), abi.encodeCall(PitchEscrow.refund, (keccak256("b"))));
        e.refund(keccak256("a"));
        _assertReentryBlocked(evil, e);
    }

    function test_reentrancy_blockedDuringCancel() public {
        (ReentrantToken evil, PitchEscrow e) = _evilEscrowWithTwoReviews();

        // During the refund transfer for "a" (sent by the escrow), the token calls back as the escrow;
        // the guard trips before any authorization check.
        evil.arm(address(e), abi.encodeCall(PitchEscrow.cancel, (keccak256("b"))));
        vm.prank(curator);
        e.cancel(keccak256("a"));
        _assertReentryBlocked(evil, e);
        assertEq(evil.balanceOf(artist), AMOUNT);
    }

    function test_reentrancy_blockedDuringDecideFeeTransfer() public {
        (ReentrantToken evil, PitchEscrow e) = _evilEscrowWithTwoReviews();

        // During the first (fee) transfer for "a", the token tries to cancel "b" re-entrantly.
        evil.arm(address(e), abi.encodeCall(PitchEscrow.cancel, (keccak256("b"))));
        vm.prank(operator);
        e.decide(keccak256("a"), false, FEEDBACK);

        _assertReentryBlocked(evil, e);
        assertEq(evil.balanceOf(feeRecipient), FEE);
        assertEq(evil.balanceOf(curator), CURATOR_NET);
    }

    function test_reentrancy_blockedDecideIntoDecide() public {
        (ReentrantToken evil, PitchEscrow e) = _evilEscrowWithTwoReviews();

        evil.arm(address(e), abi.encodeCall(PitchEscrow.decide, (keccak256("b"), true, FEEDBACK)));
        vm.prank(operator);
        e.decide(keccak256("a"), true, FEEDBACK);

        _assertReentryBlocked(evil, e);
    }

    // ---------------------------------------------------------------- fuzz

    function testFuzz_open_amountAndDeadline(uint96 amount, uint256 window, uint256 extra) public {
        amount = uint96(bound(amount, 1, type(uint96).max));
        window = bound(window, 1, 30 days);
        extra = bound(extra, 0, 1_000_000e6);
        uint40 dl = uint40(block.timestamp + window);

        _pay(uint256(amount) + extra);
        vm.prank(operator);
        escrow.open(ID, artist, curator, amount, dl);

        assertEq(escrow.totalHeld(), amount);
        assertEq(escrow.unallocated(), extra);
    }

    /// @dev Everything outside (now, now + 30 days] reverts.
    function testFuzz_open_rejectsOutOfWindowDeadline(uint256 dl, bool tooLate) public {
        _pay(AMOUNT);
        dl = tooLate ? bound(dl, block.timestamp + 30 days + 1, type(uint40).max) : bound(dl, 0, block.timestamp);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.InvalidDeadline.selector);
        escrow.open(ID, artist, curator, AMOUNT, uint40(dl));
    }

    function testFuzz_open_rejectsWhenUnderfunded(uint96 amount, uint256 paid) public {
        amount = uint96(bound(amount, 1, type(uint96).max));
        paid = bound(paid, 0, uint256(amount) - 1);
        _pay(paid);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.InsufficientUnallocated.selector, paid, amount));
        escrow.open(ID, artist, curator, amount, deadline);
    }

    /// @dev At any time t, exactly one of {decide, refund} succeeds. Decide (accept or reject) splits amount into
    ///      curator + fee; refund pays the artist the full amount and the fee recipient nothing.
    function testFuzz_settlementAtTime(uint96 amount, uint256 window, uint256 t, bool accepted) public {
        amount = uint96(bound(amount, 1, type(uint96).max));
        window = bound(window, 1, 30 days);
        uint256 start = vm.getBlockTimestamp();
        uint40 dl = uint40(start + window);
        t = bound(t, start, uint256(dl) + 365 days);

        _pay(amount);
        vm.prank(operator);
        escrow.open(ID, artist, curator, amount, dl);
        vm.warp(t);

        if (t <= dl) {
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlineNotPassed.selector, ID));
            escrow.refund(ID);
            _decide(ID, accepted);
            uint256 fee = (uint256(amount) * FEE_BPS) / 10_000;
            assertEq(usdc.balanceOf(curator), amount - fee);
            assertEq(usdc.balanceOf(feeRecipient), fee);
            assertEq(usdc.balanceOf(artist), 0);
            assertEq(escrow.getReview(ID).accepted, accepted);
        } else {
            vm.prank(operator);
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlinePassed.selector, ID));
            escrow.decide(ID, accepted, FEEDBACK);
            escrow.refund(ID);
            assertEq(usdc.balanceOf(artist), amount);
            assertEq(usdc.balanceOf(curator), 0);
            assertEq(usdc.balanceOf(feeRecipient), 0);
        }
        assertEq(escrow.totalHeld(), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    /// @dev Once settled by any path, no other path can settle again (no double payout).
    function testFuzz_noDoubleSettlement(uint8 firstPath, uint8 secondPath, bool accepted) public {
        _openDefault();
        firstPath = uint8(bound(firstPath, 0, 2));
        secondPath = uint8(bound(secondPath, 0, 2));
        _settle(firstPath, accepted);
        uint256 artistBal = usdc.balanceOf(artist);
        uint256 curatorBal = usdc.balanceOf(curator);
        uint256 feeBal = usdc.balanceOf(feeRecipient);

        vm.warp(uint256(deadline) + 1); // make refund time-valid, so only NotPending can stop it
        if (secondPath == 0) {
            vm.warp(deadline); // decide time-valid
            vm.prank(operator);
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
            escrow.decide(ID, !accepted, FEEDBACK);
        } else if (secondPath == 1) {
            vm.prank(curator);
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
            escrow.cancel(ID);
        } else {
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
            escrow.refund(ID);
        }
        assertEq(usdc.balanceOf(artist), artistBal);
        assertEq(usdc.balanceOf(curator), curatorBal);
        assertEq(usdc.balanceOf(feeRecipient), feeBal);
        assertEq(artistBal + curatorBal + feeBal, AMOUNT);
    }

    function _settle(uint8 path, bool accepted) internal {
        if (path == 0) {
            _decide(ID, accepted);
        } else if (path == 1) {
            vm.prank(curator);
            escrow.cancel(ID);
        } else {
            vm.warp(uint256(deadline) + 1);
            escrow.refund(ID);
        }
    }

    function testFuzz_sweepNeverTouchesHeld(uint96 held, uint256 stray) public {
        held = uint96(bound(held, 1, type(uint96).max));
        stray = bound(stray, 1, type(uint128).max);
        _pay(uint256(held) + stray);
        vm.prank(operator);
        escrow.open(ID, artist, curator, held, deadline);

        vm.prank(owner);
        escrow.sweep(owner);

        assertEq(usdc.balanceOf(owner), stray);
        assertEq(usdc.balanceOf(address(escrow)), held);
        assertEq(escrow.unallocated(), 0);

        vm.warp(uint256(deadline) + 1);
        escrow.refund(ID);
        assertEq(usdc.balanceOf(artist), held);
    }

    function testFuzz_onlyOperatorCanOpen(address caller) public {
        vm.assume(caller != operator);
        _pay(AMOUNT);
        vm.prank(caller);
        vm.expectRevert(PitchEscrow.NotOperator.selector);
        escrow.open(ID, artist, curator, AMOUNT, deadline);
    }

    function testFuzz_onlyOperatorCanDecide(address caller, bool accepted, bytes32 feedbackHash) public {
        vm.assume(caller != operator);
        _openDefault();
        vm.prank(caller);
        vm.expectRevert(PitchEscrow.NotOperator.selector);
        escrow.decide(ID, accepted, feedbackHash);
    }

    function testFuzz_onlyCuratorOrOperatorCanCancel(address caller) public {
        vm.assume(caller != operator && caller != curator);
        _openDefault();
        vm.prank(caller);
        vm.expectRevert(PitchEscrow.NotCuratorOrOperator.selector);
        escrow.cancel(ID);
    }

    /// @dev Any non-zero feedback hash is accepted and emitted verbatim; zero is always refused.
    function testFuzz_decide_feedbackHash(bytes32 feedbackHash, bool accepted) public {
        _openDefault();
        vm.prank(operator);
        if (feedbackHash == bytes32(0)) {
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.EmptyFeedback.selector, ID));
            escrow.decide(ID, accepted, feedbackHash);
            assertEq(uint8(_status(ID)), uint8(PitchEscrow.Status.Pending));
        } else {
            vm.expectEmit(address(escrow));
            emit ReviewDecided(ID, curator, accepted, feedbackHash, CURATOR_NET, FEE);
            escrow.decide(ID, accepted, feedbackHash);
            assertEq(uint8(_status(ID)), uint8(PitchEscrow.Status.Decided));
        }
    }

    // ---------------------------------------------------------------- fuzz: fee

    /// @dev Over the whole accepted domain, for both outcomes: fee rounds down, curator + fee == amount,
    ///      escrow ends empty, artist gets nothing.
    function testFuzz_decide_feeMath(uint96 amount, uint256 bps, bool accepted) public {
        amount = uint96(bound(amount, 1, type(uint96).max));
        uint16 b = uint16(bound(bps, 0, 2000));
        _setFee(b, feeRecipient);
        _openAmount(ID, amount);
        _decide(ID, accepted);

        uint256 fee = usdc.balanceOf(feeRecipient);
        uint256 net = usdc.balanceOf(curator);
        assertEq(fee + net, amount, "sum == amount");
        assertEq(fee, (uint256(amount) * b) / 10_000, "fee formula");
        // round down: fee is the largest integer with fee * 10_000 <= amount * bps
        assertLe(fee * 10_000, uint256(amount) * b);
        assertGt((fee + 1) * 10_000, uint256(amount) * b);
        assertLe(fee, uint256(amount) / 5, "never above 20%");
        assertEq(usdc.balanceOf(artist), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalHeld(), 0);
    }

    /// @dev Accept and reject pay out identically for the same amount and fee.
    function testFuzz_decide_outcomeDoesNotChangePayout(uint96 amount, uint256 bps) public {
        amount = uint96(bound(amount, 1, type(uint96).max / 2));
        _setFee(uint16(bound(bps, 0, 2000)), feeRecipient);
        bytes32 a = keccak256("accept");
        bytes32 r = keccak256("reject");
        _openAmount(a, amount);
        _openAmount(r, amount);

        _decide(a, true);
        uint256 curatorAfterAccept = usdc.balanceOf(curator);
        uint256 feeAfterAccept = usdc.balanceOf(feeRecipient);
        _decide(r, false);
        assertEq(usdc.balanceOf(curator) - curatorAfterAccept, curatorAfterAccept);
        assertEq(usdc.balanceOf(feeRecipient) - feeAfterAccept, feeAfterAccept);
    }

    /// @dev setFee between open and decide never changes that review's payout.
    function testFuzz_feeSnapshot(uint96 amount, uint256 bpsAtOpen, uint256 bpsLater, bool accepted) public {
        amount = uint96(bound(amount, 1, type(uint96).max));
        uint16 b0 = uint16(bound(bpsAtOpen, 0, 2000));
        uint16 b1 = uint16(bound(bpsLater, 0, 2000));
        _setFee(b0, feeRecipient);
        _openAmount(ID, amount);
        _setFee(b1, feeRecipient);
        assertEq(escrow.getReview(ID).feeBps, b0);
        _decide(ID, accepted);

        uint256 expectedFee = (uint256(amount) * b0) / 10_000;
        assertEq(usdc.balanceOf(feeRecipient), expectedFee);
        assertEq(usdc.balanceOf(curator), amount - expectedFee);
    }

    function testFuzz_setFee_bounds(uint16 bps) public {
        vm.prank(owner);
        if (bps > 2000) {
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.FeeTooHigh.selector, bps));
            escrow.setFee(bps, feeRecipient);
            assertEq(escrow.feeBps(), FEE_BPS);
        } else {
            escrow.setFee(bps, feeRecipient);
            assertEq(escrow.feeBps(), bps);
        }
    }

    function testFuzz_onlyOwnerCanSetFee(address caller) public {
        vm.assume(caller != owner);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, caller));
        escrow.setFee(0, feeRecipient);
    }

    /// @dev Cancel (any time) and refund (after deadline) always return 100% to the artist, 0 to the fee recipient.
    function testFuzz_refundsNeverPayFee(uint96 amount, uint256 bps, bool viaCancel, bool byCurator, uint256 t) public {
        amount = uint96(bound(amount, 1, type(uint96).max));
        _setFee(uint16(bound(bps, 0, 2000)), feeRecipient);
        _openAmount(ID, amount);
        if (viaCancel) {
            vm.warp(bound(t, block.timestamp, uint256(deadline) + 365 days));
            vm.prank(byCurator ? curator : operator);
            escrow.cancel(ID);
        } else {
            vm.warp(bound(t, uint256(deadline) + 1, uint256(deadline) + 365 days));
            escrow.refund(ID);
        }
        assertEq(usdc.balanceOf(artist), amount);
        assertEq(usdc.balanceOf(feeRecipient), 0);
        assertEq(usdc.balanceOf(curator), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }
}
