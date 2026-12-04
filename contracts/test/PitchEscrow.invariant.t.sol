// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PitchEscrow} from "../src/PitchEscrow.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";

/// @dev Drives the escrow only through valid transitions so fail_on_revert = true surfaces real bugs.
contract EscrowHandler is Test {
    PitchEscrow public immutable escrow;
    MockUSDC public immutable usdc;
    address public immutable owner;
    address public immutable operator;
    address public immutable sink = address(0x5111C);
    address public immutable feeRecipient;

    address[] internal artists;
    address[] internal curators;
    bytes32[] public ids;
    uint256 internal nonce;

    uint256 public ghostDeposited;
    /// @dev Gross amount of released reviews; always ghostCuratorPaid + ghostFees.
    uint256 public ghostReleased;
    uint256 public ghostCuratorPaid;
    uint256 public ghostFees;
    uint256 public ghostRefunded;
    uint256 public ghostSwept;
    mapping(bytes4 => uint256) public calls;

    constructor(PitchEscrow escrow_, MockUSDC usdc_, address owner_, address operator_, address feeRecipient_) {
        escrow = escrow_;
        usdc = usdc_;
        owner = owner_;
        operator = operator_;
        feeRecipient = feeRecipient_;
        for (uint256 i; i < 3; ++i) {
            artists.push(makeAddr(string.concat("artist", vm.toString(i))));
            curators.push(makeAddr(string.concat("curator", vm.toString(i))));
        }
    }

    function idsLength() external view returns (uint256) {
        return ids.length;
    }

    /// @dev x402 settlement: USDC arrives with no callback.
    function pay(uint256 amount) external {
        amount = bound(amount, 1, 1_000e6);
        usdc.mint(address(escrow), amount);
        ghostDeposited += amount;
        calls[this.pay.selector]++;
    }

    function open(uint256 artistSeed, uint256 curatorSeed, uint256 amount, uint256 window) external {
        uint256 available = escrow.unallocated();
        if (available == 0) return;
        amount = bound(amount, 1, available > type(uint96).max ? type(uint96).max : available);
        window = bound(window, 1, escrow.MAX_REVIEW_WINDOW());
        bytes32 id = keccak256(abi.encode("review", nonce++));

        vm.prank(operator);
        escrow.open(
            id,
            artists[artistSeed % artists.length],
            curators[curatorSeed % curators.length],
            uint96(amount),
            uint40(block.timestamp + window)
        );
        ids.push(id);
        calls[this.open.selector]++;
    }

    function release(uint256 seed) external {
        (bool found, bytes32 id) = _findPending(seed, true);
        if (!found) return;
        PitchEscrow.Review memory r = escrow.getReview(id);
        uint256 curatorBefore = usdc.balanceOf(r.curator);
        uint256 feeBefore = usdc.balanceOf(feeRecipient);
        vm.prank(operator);
        escrow.release(id);
        uint256 curatorPaid = usdc.balanceOf(r.curator) - curatorBefore;
        uint256 fee = usdc.balanceOf(feeRecipient) - feeBefore;
        // Payout uses the rate snapshotted at open, whatever setFee did since.
        assertEq(fee, (uint256(r.amount) * r.feeBps) / 10_000, "fee uses snapshot");
        assertEq(curatorPaid + fee, r.amount, "release splits amount exactly");
        ghostReleased += r.amount;
        ghostCuratorPaid += curatorPaid;
        ghostFees += fee;
        calls[this.release.selector]++;
    }

    function reject(uint256 seed, bool byCurator) external {
        if (ids.length == 0) return;
        bytes32 id;
        bool found;
        for (uint256 i; i < ids.length; ++i) {
            bytes32 candidate = ids[(seed % ids.length + i) % ids.length];
            if (escrow.getReview(candidate).status == PitchEscrow.Status.Pending) {
                (id, found) = (candidate, true);
                break;
            }
        }
        if (!found) return;
        PitchEscrow.Review memory r = escrow.getReview(id);
        vm.prank(byCurator ? r.curator : operator);
        escrow.reject(id);
        ghostRefunded += r.amount;
        calls[this.reject.selector]++;
    }

    function refund(uint256 seed, address caller) external {
        (bool found, bytes32 id) = _findPending(seed, false);
        if (!found) return;
        PitchEscrow.Review memory r = escrow.getReview(id);
        vm.prank(caller);
        escrow.refund(id);
        ghostRefunded += r.amount;
        calls[this.refund.selector]++;
    }

    function sweep() external {
        uint256 amount = escrow.unallocated();
        if (amount == 0) return;
        vm.prank(owner);
        escrow.sweep(sink);
        ghostSwept += amount;
        calls[this.sweep.selector]++;
    }

    /// @dev Owner changes the rate at random points; open reviews must keep their snapshot.
    function setFee(uint256 bps) external {
        uint16 b = uint16(bound(bps, 0, escrow.MAX_FEE_BPS()));
        vm.prank(owner);
        escrow.setFee(b, feeRecipient);
        calls[this.setFee.selector]++;
    }

    function warp(uint256 secs) external {
        secs = bound(secs, 0, 10 days);
        vm.warp(block.timestamp + secs);
        calls[this.warp.selector]++;
    }

    /// @param beforeDeadline true: find a review still releasable; false: find one already refundable.
    function _findPending(uint256 seed, bool beforeDeadline) internal view returns (bool, bytes32) {
        uint256 n = ids.length;
        for (uint256 i; i < n; ++i) {
            bytes32 id = ids[(seed % n + i) % n];
            PitchEscrow.Review memory r = escrow.getReview(id);
            if (r.status != PitchEscrow.Status.Pending) continue;
            if (beforeDeadline == (block.timestamp <= r.deadline)) return (true, id);
        }
        return (false, bytes32(0));
    }
}

contract PitchEscrowInvariantTest is StdInvariant, Test {
    PitchEscrow internal escrow;
    MockUSDC internal usdc;
    EscrowHandler internal handler;

    function setUp() public {
        vm.warp(1_750_000_000);
        address owner = makeAddr("owner");
        address operator = makeAddr("operator");
        usdc = new MockUSDC();
        address feeRecipient = makeAddr("feeRecipient");
        escrow = new PitchEscrow(IERC20(address(usdc)), owner, operator, 1000, feeRecipient);
        handler = new EscrowHandler(escrow, usdc, owner, operator, feeRecipient);
        targetContract(address(handler));
    }

    /// @dev totalHeld equals the exact sum of Pending amounts (no drift either way).
    function invariant_totalHeldEqualsSumOfPending() public view {
        uint256 sum;
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            PitchEscrow.Review memory r = escrow.getReview(handler.ids(i));
            if (r.status == PitchEscrow.Status.Pending) sum += r.amount;
        }
        assertEq(escrow.totalHeld(), sum);
    }

    function invariant_balanceCoversHeld() public view {
        assertGe(usdc.balanceOf(address(escrow)), escrow.totalHeld());
        assertEq(escrow.unallocated(), usdc.balanceOf(address(escrow)) - escrow.totalHeld());
    }

    /// @dev Custody conservation: every unit that came in is either still here or left through a tracked exit
    ///      (curator payout, platform fee, artist refund, sweep).
    function invariant_conservation() public view {
        assertEq(
            usdc.balanceOf(address(escrow)),
            handler.ghostDeposited() - handler.ghostCuratorPaid() - handler.ghostFees() - handler.ghostRefunded()
                - handler.ghostSwept()
        );
        assertEq(handler.ghostReleased(), handler.ghostCuratorPaid() + handler.ghostFees());
        assertEq(usdc.balanceOf(handler.sink()), handler.ghostSwept());
        assertEq(usdc.balanceOf(handler.feeRecipient()), handler.ghostFees());
    }

    /// @dev Fee is bounded by MAX_FEE_BPS of everything released, and every Pending snapshot is within bounds.
    function invariant_feeBounded() public view {
        assertLe(handler.ghostFees() * 10_000, handler.ghostReleased() * escrow.MAX_FEE_BPS());
        assertLe(escrow.feeBps(), escrow.MAX_FEE_BPS());
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            assertLe(escrow.getReview(handler.ids(i)).feeBps, escrow.MAX_FEE_BPS());
        }
    }
}
