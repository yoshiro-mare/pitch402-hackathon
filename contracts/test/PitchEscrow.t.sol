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
    uint96 internal constant AMOUNT = 5_000_000; // 5 USDC
    uint16 internal constant FEE_BPS = 1000; // 10%
    uint96 internal constant FEE = 500_000; // 10% of AMOUNT
    uint96 internal constant CURATOR_NET = AMOUNT - FEE;
    uint40 internal deadline;

    event ReviewOpened(
        bytes32 indexed id, address indexed artist, address indexed curator, uint96 amount, uint40 deadline
    );
    event ReviewReleased(bytes32 indexed id, address indexed curator, uint96 curatorAmount, uint96 fee);
    event ReviewRefunded(bytes32 indexed id, address indexed artist, uint96 amount, PitchEscrow.RefundReason reason);
    event OperatorUpdated(address indexed previousOperator, address indexed newOperator);
    event Swept(address indexed to, uint256 amount);
    event FeeUpdated(uint16 feeBps, address indexed feeRecipient);

    function setUp() public {
        vm.warp(1_750_000_000);
        usdc = new MockUSDC();
        escrow = new PitchEscrow(IERC20(address(usdc)), owner, operator, FEE_BPS, feeRecipient);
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

    function _release(bytes32 id) internal {
        vm.prank(operator);
        escrow.release(id);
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
    }

    function test_constructor_emitsFeeUpdated() public {
        vm.expectEmit();
        emit FeeUpdated(FEE_BPS, feeRecipient);
        new PitchEscrow(IERC20(address(usdc)), owner, operator, FEE_BPS, feeRecipient);
    }

    function test_constructor_acceptsMaxFee() public {
        PitchEscrow e = new PitchEscrow(IERC20(address(usdc)), owner, operator, 2000, feeRecipient);
        assertEq(e.feeBps(), 2000);
    }

    function test_constructor_revertsAboveMaxFee() public {
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.FeeTooHigh.selector, uint16(2001)));
        new PitchEscrow(IERC20(address(usdc)), owner, operator, 2001, feeRecipient);
    }

    function test_constructor_revertsOnZeroFeeRecipient() public {
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        new PitchEscrow(IERC20(address(usdc)), owner, operator, FEE_BPS, address(0));
    }

    function test_constructor_revertsOnZeroUsdc() public {
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        new PitchEscrow(IERC20(address(0)), owner, operator, FEE_BPS, feeRecipient);
    }

    function test_constructor_revertsOnZeroOperator() public {
        vm.expectRevert(PitchEscrow.ZeroAddress.selector);
        new PitchEscrow(IERC20(address(usdc)), owner, address(0), FEE_BPS, feeRecipient);
    }

    function test_constructor_revertsOnZeroOwner() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableInvalidOwner.selector, address(0)));
        new PitchEscrow(IERC20(address(usdc)), address(0), operator, FEE_BPS, feeRecipient);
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

    function test_open_revertsOnReuseOfSettledId() public {
        _openDefault();
        vm.prank(operator);
        escrow.release(ID);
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

    // ---------------------------------------------------------------- release

    function test_release_happyPath() public {
        _openDefault();
        vm.expectEmit(address(escrow));
        emit ReviewReleased(ID, curator, CURATOR_NET, FEE);
        vm.prank(operator);
        escrow.release(ID);

        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalHeld(), 0);
        assertEq(uint8(_status(ID)), uint8(PitchEscrow.Status.Released));
    }

    function test_release_atExactDeadline() public {
        _openDefault();
        vm.warp(deadline);
        vm.prank(operator);
        escrow.release(ID);
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
    }

    function test_release_revertsAtDeadlinePlusOne() public {
        _openDefault();
        vm.warp(uint256(deadline) + 1);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlinePassed.selector, ID));
        escrow.release(ID);
    }

    function test_release_revertsForNonOperator() public {
        _openDefault();
        address[3] memory callers = [owner, curator, artist];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(PitchEscrow.NotOperator.selector);
            escrow.release(ID);
        }
    }

    function test_release_revertsOnUnknownId() public {
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.release(ID);
    }

    function test_release_revertsOnDoubleRelease() public {
        _openDefault();
        vm.prank(operator);
        escrow.release(ID);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.release(ID);
    }

    function test_release_revertsAfterReject() public {
        _openDefault();
        vm.prank(curator);
        escrow.reject(ID);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.release(ID);
    }

    // ---------------------------------------------------------------- reject

    function test_reject_byCurator() public {
        _openDefault();
        vm.expectEmit(address(escrow));
        emit ReviewRefunded(ID, artist, AMOUNT, PitchEscrow.RefundReason.Rejected);
        vm.prank(curator);
        escrow.reject(ID);

        assertEq(usdc.balanceOf(artist), AMOUNT);
        assertEq(escrow.totalHeld(), 0);
        assertEq(uint8(_status(ID)), uint8(PitchEscrow.Status.Refunded));
    }

    function test_reject_byOperator() public {
        _openDefault();
        vm.prank(operator);
        escrow.reject(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
    }

    function test_reject_afterDeadlineStillRefundsArtist() public {
        _openDefault();
        vm.warp(uint256(deadline) + 1 days);
        vm.prank(curator);
        escrow.reject(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
    }

    function test_reject_revertsForOthers() public {
        _openDefault();
        address[3] memory callers = [owner, artist, stranger];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(PitchEscrow.NotCuratorOrOperator.selector);
            escrow.reject(ID);
        }
    }

    function test_reject_revertsForOtherReviewsCurator() public {
        _openDefault();
        address otherCurator = makeAddr("otherCurator");
        _pay(AMOUNT);
        vm.prank(operator);
        escrow.open(keccak256("other"), artist, otherCurator, AMOUNT, deadline);

        vm.prank(otherCurator);
        vm.expectRevert(PitchEscrow.NotCuratorOrOperator.selector);
        escrow.reject(ID);
    }

    function test_reject_revertsOnDoubleSettle() public {
        _openDefault();
        vm.prank(curator);
        escrow.reject(ID);
        vm.prank(curator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.reject(ID);
    }

    function test_reject_revertsAfterRelease() public {
        _openDefault();
        vm.prank(operator);
        escrow.release(ID);
        vm.prank(curator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.reject(ID);
    }

    function test_reject_revertsOnUnknownId() public {
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.reject(ID);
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
    }

    function test_refund_revertsAfterRelease() public {
        _openDefault();
        vm.prank(operator);
        escrow.release(ID);
        vm.warp(uint256(deadline) + 1);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.refund(ID);
    }

    function test_refund_revertsOnUnknownId() public {
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.refund(ID);
    }

    /// @dev Release and refund windows never overlap: at every instant exactly one of them is possible.
    function test_releaseAndRefundWindowsAreDisjoint() public {
        _openDefault();
        uint256 snap = vm.snapshotState();

        vm.warp(deadline);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlineNotPassed.selector, ID));
        escrow.refund(ID);
        vm.prank(operator);
        escrow.release(ID); // ok

        vm.revertToState(snap);
        vm.warp(uint256(deadline) + 1);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlinePassed.selector, ID));
        escrow.release(ID);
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
        vm.prank(operator);
        escrow.release(ID);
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
    }

    function test_unallocated_tracksBalanceMinusHeld() public {
        assertEq(escrow.unallocated(), 0);
        _pay(10_000_000);
        assertEq(escrow.unallocated(), 10_000_000);
        vm.prank(operator);
        escrow.open(ID, artist, curator, AMOUNT, deadline);
        assertEq(escrow.unallocated(), 10_000_000 - AMOUNT);
    }

    // ---------------------------------------------------------------- fee: release math

    function test_release_zeroFeePaysCuratorInFullAndSkipsFeeTransfer() public {
        _setFee(0, feeRecipient);
        _openAmount(ID, AMOUNT);
        assertEq(escrow.getReview(ID).feeBps, 0);

        vm.expectCall(address(usdc), abi.encodeCall(IERC20.transfer, (feeRecipient, 0)), 0);
        vm.expectEmit(address(escrow));
        emit ReviewReleased(ID, curator, AMOUNT, 0);
        _release(ID);

        assertEq(usdc.balanceOf(curator), AMOUNT);
        assertEq(usdc.balanceOf(feeRecipient), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_release_tenPercentFee() public {
        _openAmount(ID, 1_000_000); // 1 USDC
        vm.expectEmit(address(escrow));
        emit ReviewReleased(ID, curator, 900_000, 100_000);
        _release(ID);
        assertEq(usdc.balanceOf(curator), 900_000);
        assertEq(usdc.balanceOf(feeRecipient), 100_000);
    }

    function test_release_maxFee() public {
        _setFee(2000, feeRecipient);
        _openAmount(ID, AMOUNT);
        vm.expectEmit(address(escrow));
        emit ReviewReleased(ID, curator, 4_000_000, 1_000_000);
        _release(ID);
        assertEq(usdc.balanceOf(curator), 4_000_000);
        assertEq(usdc.balanceOf(feeRecipient), 1_000_000);
    }

    /// @dev Tiny amounts round the fee DOWN, so the curator keeps the dust.
    function test_release_oddAmountsRoundInCuratorsFavour() public {
        uint96[6] memory amounts = [uint96(1), 3, 9, 10, 19, 4_999_999];
        uint96[6] memory feesAt10 = [uint96(0), 0, 0, 1, 1, 499_999];
        uint96[6] memory feesAt20 = [uint96(0), 0, 1, 2, 3, 999_999];
        for (uint256 i; i < amounts.length; ++i) {
            bytes32 a = keccak256(abi.encode("ten", i));
            _openAmount(a, amounts[i]);
            uint256 c0 = usdc.balanceOf(curator);
            uint256 f0 = usdc.balanceOf(feeRecipient);
            _release(a);
            assertEq(usdc.balanceOf(feeRecipient) - f0, feesAt10[i], "fee @1000");
            assertEq(usdc.balanceOf(curator) - c0, amounts[i] - feesAt10[i], "curator @1000");
        }
        _setFee(2000, feeRecipient);
        for (uint256 i; i < amounts.length; ++i) {
            bytes32 a = keccak256(abi.encode("twenty", i));
            _openAmount(a, amounts[i]);
            uint256 c0 = usdc.balanceOf(curator);
            uint256 f0 = usdc.balanceOf(feeRecipient);
            _release(a);
            assertEq(usdc.balanceOf(feeRecipient) - f0, feesAt20[i], "fee @2000");
            assertEq(usdc.balanceOf(curator) - c0, amounts[i] - feesAt20[i], "curator @2000");
        }
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalHeld(), 0);
    }

    function test_release_maxUint96AmountDoesNotOverflow() public {
        _setFee(2000, feeRecipient);
        uint96 amount = type(uint96).max;
        _openAmount(ID, amount);
        _release(ID);
        uint256 fee = (uint256(amount) * 2000) / 10_000;
        assertEq(usdc.balanceOf(feeRecipient), fee);
        assertEq(usdc.balanceOf(curator), uint256(amount) - fee);
    }

    // ---------------------------------------------------------------- fee: snapshot

    function test_feeSnapshot_raiseAfterOpenDoesNotChangePayout() public {
        _openDefault(); // snapshotted at 1000
        _setFee(2000, feeRecipient);
        assertEq(escrow.getReview(ID).feeBps, FEE_BPS);

        _release(ID);
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
    }

    function test_feeSnapshot_lowerAfterOpenDoesNotChangePayout() public {
        _openDefault(); // snapshotted at 1000
        _setFee(0, feeRecipient);
        _release(ID);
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

        _release(ID);
        _release(id2);
        assertEq(usdc.balanceOf(feeRecipient), FEE + 1_000_000);
        assertEq(usdc.balanceOf(curator), CURATOR_NET + 4_000_000);
    }

    /// @dev Recipient is read at release time (rate is not): fee goes to whoever is recipient then.
    function test_feeRecipient_readAtRelease() public {
        _openDefault();
        address next = makeAddr("nextFeeRecipient");
        _setFee(2000, next);
        _release(ID);
        assertEq(usdc.balanceOf(next), FEE); // still the 10% snapshot
        assertEq(usdc.balanceOf(feeRecipient), 0);
    }

    /// @dev A USDC-blocklisted fee recipient blocks release until the owner rotates it; funds are never stranded.
    function test_feeRecipient_blockedCanBeRotated() public {
        BlocklistUSDC bl = new BlocklistUSDC();
        PitchEscrow e = new PitchEscrow(IERC20(address(bl)), owner, operator, FEE_BPS, feeRecipient);
        bl.mint(address(e), AMOUNT);
        vm.prank(operator);
        e.open(ID, artist, curator, AMOUNT, deadline);

        bl.setBlocked(feeRecipient, true);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(BlocklistUSDC.Blocked.selector, feeRecipient));
        e.release(ID);
        assertEq(uint8(e.getReview(ID).status), uint8(PitchEscrow.Status.Pending));
        assertEq(e.totalHeld(), AMOUNT);

        address next = makeAddr("nextFeeRecipient");
        vm.prank(owner);
        e.setFee(FEE_BPS, next);
        vm.prank(operator);
        e.release(ID);
        assertEq(bl.balanceOf(next), FEE);
        assertEq(bl.balanceOf(curator), CURATOR_NET);
    }

    // ---------------------------------------------------------------- fee: no fee on refunds

    function test_reject_byCuratorPaysNoFee() public {
        _openDefault();
        vm.prank(curator);
        escrow.reject(ID);
        assertEq(usdc.balanceOf(artist), AMOUNT);
        assertEq(usdc.balanceOf(feeRecipient), 0);
        assertEq(usdc.balanceOf(curator), 0);
    }

    function test_reject_byOperatorPaysNoFee() public {
        _openDefault();
        vm.prank(operator);
        escrow.reject(ID);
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

    function test_reentrancy_blockedDuringRefund() public {
        ReentrantToken evil = new ReentrantToken();
        PitchEscrow e = new PitchEscrow(IERC20(address(evil)), owner, operator, FEE_BPS, feeRecipient);
        evil.mint(address(e), uint256(AMOUNT) * 2);
        vm.startPrank(operator);
        e.open(keccak256("a"), artist, curator, AMOUNT, deadline);
        e.open(keccak256("b"), artist, curator, AMOUNT, deadline);
        vm.stopPrank();
        vm.warp(uint256(deadline) + 1);

        // During the transfer for "a", the token tries to refund "b" re-entrantly.
        evil.arm(address(e), abi.encodeCall(PitchEscrow.refund, (keccak256("b"))));
        e.refund(keccak256("a"));

        assertFalse(evil.reentered());
        assertEq(bytes4(evil.revertData()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(uint8(e.getReview(keccak256("b")).status), uint8(PitchEscrow.Status.Pending));
        assertEq(e.totalHeld(), AMOUNT);
    }

    function test_reentrancy_blockedDuringReleaseFeeTransfer() public {
        ReentrantToken evil = new ReentrantToken();
        PitchEscrow e = new PitchEscrow(IERC20(address(evil)), owner, operator, FEE_BPS, feeRecipient);
        evil.mint(address(e), uint256(AMOUNT) * 2);
        vm.startPrank(operator);
        e.open(keccak256("a"), artist, curator, AMOUNT, deadline);
        e.open(keccak256("b"), artist, curator, AMOUNT, deadline);
        vm.stopPrank();

        // During the first (fee) transfer for "a", the token tries to reject "b" re-entrantly.
        evil.arm(address(e), abi.encodeCall(PitchEscrow.reject, (keccak256("b"))));
        vm.prank(operator);
        e.release(keccak256("a"));

        assertFalse(evil.reentered());
        assertEq(bytes4(evil.revertData()), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        assertEq(uint8(e.getReview(keccak256("b")).status), uint8(PitchEscrow.Status.Pending));
        assertEq(evil.balanceOf(feeRecipient), FEE);
        assertEq(evil.balanceOf(curator), CURATOR_NET);
        assertEq(e.totalHeld(), AMOUNT);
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

    /// @dev At any time t, exactly one of {release, refund} succeeds. Release splits amount into curator + fee;
    ///      refund pays the artist the full amount and the fee recipient nothing.
    function testFuzz_settlementAtTime(uint96 amount, uint256 window, uint256 t) public {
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
            vm.prank(operator);
            escrow.release(ID);
            uint256 fee = (uint256(amount) * FEE_BPS) / 10_000;
            assertEq(usdc.balanceOf(curator), amount - fee);
            assertEq(usdc.balanceOf(feeRecipient), fee);
            assertEq(usdc.balanceOf(artist), 0);
        } else {
            vm.prank(operator);
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlinePassed.selector, ID));
            escrow.release(ID);
            escrow.refund(ID);
            assertEq(usdc.balanceOf(artist), amount);
            assertEq(usdc.balanceOf(curator), 0);
            assertEq(usdc.balanceOf(feeRecipient), 0);
        }
        assertEq(escrow.totalHeld(), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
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

    function testFuzz_onlyCuratorOrOperatorCanReject(address caller) public {
        vm.assume(caller != operator && caller != curator);
        _openDefault();
        vm.prank(caller);
        vm.expectRevert(PitchEscrow.NotCuratorOrOperator.selector);
        escrow.reject(ID);
    }

    // ---------------------------------------------------------------- fuzz: fee

    /// @dev Over the whole accepted domain: fee rounds down, curator + fee == amount, escrow ends empty.
    function testFuzz_release_feeMath(uint96 amount, uint256 bps) public {
        amount = uint96(bound(amount, 1, type(uint96).max));
        uint16 b = uint16(bound(bps, 0, 2000));
        _setFee(b, feeRecipient);
        _openAmount(ID, amount);
        _release(ID);

        uint256 fee = usdc.balanceOf(feeRecipient);
        uint256 net = usdc.balanceOf(curator);
        assertEq(fee + net, amount, "sum == amount");
        assertEq(fee, (uint256(amount) * b) / 10_000, "fee formula");
        // round down: fee is the largest integer with fee * 10_000 <= amount * bps
        assertLe(fee * 10_000, uint256(amount) * b);
        assertGt((fee + 1) * 10_000, uint256(amount) * b);
        assertLe(fee, uint256(amount) / 5, "never above 20%");
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalHeld(), 0);
    }

    /// @dev setFee between open and release never changes that review's payout.
    function testFuzz_feeSnapshot(uint96 amount, uint256 bpsAtOpen, uint256 bpsLater) public {
        amount = uint96(bound(amount, 1, type(uint96).max));
        uint16 b0 = uint16(bound(bpsAtOpen, 0, 2000));
        uint16 b1 = uint16(bound(bpsLater, 0, 2000));
        _setFee(b0, feeRecipient);
        _openAmount(ID, amount);
        _setFee(b1, feeRecipient);
        assertEq(escrow.getReview(ID).feeBps, b0);
        _release(ID);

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

    /// @dev Reject (any time) and refund (after deadline) always return 100% to the artist, 0 to the fee recipient.
    function testFuzz_refundsNeverPayFee(uint96 amount, uint256 bps, bool viaReject, uint256 t) public {
        amount = uint96(bound(amount, 1, type(uint96).max));
        _setFee(uint16(bound(bps, 0, 2000)), feeRecipient);
        _openAmount(ID, amount);
        if (viaReject) {
            vm.warp(bound(t, block.timestamp, uint256(deadline) + 365 days));
            vm.prank(curator);
            escrow.reject(ID);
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
