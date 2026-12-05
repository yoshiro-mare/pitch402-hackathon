// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PitchEscrow} from "../src/PitchEscrow.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {MockToken, MockPermit2, MockRouter} from "./mocks/MockSwap.sol";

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
    /// @dev Gross amount of decided reviews; always ghostCuratorPaid + ghostSwapIn + ghostFees.
    uint256 public ghostDecided;
    uint256 public ghostAcceptedCount;
    uint256 public ghostRejectedCount;
    uint256 public ghostCuratorPaid;
    uint256 public ghostFees;
    uint256 public ghostRefunded;
    uint256 public ghostSwept;
    /// @dev USDC that left the escrow into the router on successful swaps (part of the curator share).
    uint256 public ghostSwapIn;
    uint256 public ghostSwapOk;
    uint256 public ghostSwapFallback;
    mapping(bytes4 => uint256) public calls;

    MockRouter public immutable router;
    MockPermit2 public immutable permit2;
    MockToken public immutable out;

    constructor(
        PitchEscrow escrow_,
        MockUSDC usdc_,
        address owner_,
        address operator_,
        address feeRecipient_,
        MockRouter router_
    ) {
        escrow = escrow_;
        usdc = usdc_;
        router = router_;
        permit2 = router_.permit2();
        out = router_.tokenOutErc20();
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

    /// @dev Operator records an accept or a reject before the deadline; both pay the curator minus the fee.
    function decide(uint256 seed, bool accepted, bytes32 feedbackHash) external {
        (bool found, bytes32 id) = _findPending(seed, true);
        if (!found) return;
        if (feedbackHash == bytes32(0)) feedbackHash = keccak256(abi.encode(seed));
        PitchEscrow.Review memory r = escrow.getReview(id);
        uint256 curatorBefore = usdc.balanceOf(r.curator);
        uint256 feeBefore = usdc.balanceOf(feeRecipient);
        uint256 artistBefore = usdc.balanceOf(r.artist);
        vm.prank(operator);
        escrow.decide(id, accepted, feedbackHash);
        uint256 curatorPaid = usdc.balanceOf(r.curator) - curatorBefore;
        uint256 fee = usdc.balanceOf(feeRecipient) - feeBefore;
        // Payout uses the rate snapshotted at open, whatever setFee did since, and ignores the outcome.
        assertEq(fee, (uint256(r.amount) * r.feeBps) / 10_000, "fee uses snapshot");
        assertEq(curatorPaid + fee, r.amount, "decide splits amount exactly");
        assertEq(usdc.balanceOf(r.artist), artistBefore, "decide never pays the artist");
        PitchEscrow.Review memory after_ = escrow.getReview(id);
        assertEq(uint8(after_.status), uint8(PitchEscrow.Status.Decided));
        assertEq(after_.accepted, accepted);
        ghostDecided += r.amount;
        ghostCuratorPaid += curatorPaid;
        ghostFees += fee;
        if (accepted) ghostAcceptedCount++;
        else ghostRejectedCount++;
        calls[this.decide.selector]++;
    }

    /// @dev Operator decides with a payout swap through a router that misbehaves at random (pulls too much, pays too
    ///      little or nothing, reverts, reverts with a huge reason, leaves allowance, delivers elsewhere, tries to
    ///      reenter). Whatever it does: fee exact in USDC, curator share = USDC to curator + USDC to router, full
    ///      share in USDC on fallback, approvals end at zero, nothing else moves.
    struct SwapCase {
        bytes32 id;
        PitchEscrow.Review r;
        uint96 fee;
        uint96 net;
        address tokenOut;
        uint256 minOut;
        uint256 curatorUsdc0;
        uint256 fee0;
        uint256 router0;
        uint256 out0;
        uint256 artist0;
        uint256 held0;
    }

    function decideWithSwap(
        uint256 seed,
        bool accepted,
        uint8 modeSeed,
        bool viaPermit2,
        bool native,
        uint256 minOutSeed,
        uint8 reentrySeed
    ) external {
        SwapCase memory c;
        bool found;
        (found, c.id) = _findPending(seed, true);
        if (!found) return;
        MockRouter.Mode mode = MockRouter.Mode(modeSeed % 10);
        if (mode == MockRouter.Mode.GasBurn) mode = MockRouter.Mode.RevertBomb; // GasBurn has its own unit test
        router.configure(mode, viaPermit2, 1e12, 3);
        _armReentry(reentrySeed, seed);

        c.r = escrow.getReview(c.id);
        c.fee = uint96((uint256(c.r.amount) * c.r.feeBps) / 10_000);
        c.net = c.r.amount - c.fee;
        c.tokenOut = native ? address(0) : address(out);
        c.minOut = bound(minOutSeed, 1, uint256(c.net) * 1e12 / 1e6 + 1);
        c.curatorUsdc0 = usdc.balanceOf(c.r.curator);
        c.fee0 = usdc.balanceOf(feeRecipient);
        c.router0 = usdc.balanceOf(address(router));
        c.out0 = _outBal(c.tokenOut, c.r.curator);
        c.artist0 = usdc.balanceOf(c.r.artist);
        c.held0 = escrow.totalHeld();

        vm.prank(operator);
        escrow.decideWithSwap(
            c.id,
            accepted,
            keccak256(abi.encode(seed, "swap")),
            PitchEscrow.PayoutSwap({
                tokenOut: c.tokenOut,
                minOut: c.minOut,
                routerCalldata: abi.encodeCall(MockRouter.swap, (c.tokenOut, uint256(c.net), c.r.curator))
            })
        );
        router.armReentry(address(0), "", false);
        _checkSwapCase(c, accepted);
        calls[this.decideWithSwap.selector]++;
    }

    function _checkSwapCase(SwapCase memory c, bool accepted) internal {
        uint256 curatorUsdc = usdc.balanceOf(c.r.curator) - c.curatorUsdc0;
        uint256 swapIn = usdc.balanceOf(address(router)) - c.router0;
        uint256 outGot = _outBal(c.tokenOut, c.r.curator) - c.out0;
        assertEq(usdc.balanceOf(feeRecipient) - c.fee0, c.fee, "fee exact, in USDC");
        assertEq(curatorUsdc + swapIn, c.net, "curator share fully accounted");
        assertEq(usdc.balanceOf(c.r.artist), c.artist0, "decideWithSwap never pays the artist");
        assertEq(escrow.totalHeld(), c.held0 - c.r.amount);
        if (swapIn == 0 && outGot == 0) {
            assertEq(curatorUsdc, c.net, "fallback pays the full share in USDC");
            ghostSwapFallback++;
        } else {
            assertGe(outGot, c.minOut, "swap delivered at least minOut");
            ghostSwapOk++;
        }
        assertEq(usdc.allowance(address(escrow), address(router)), 0);
        assertEq(usdc.allowance(address(escrow), address(permit2)), 0);
        (uint160 p2Allowance,,) = permit2.allowance(address(escrow), address(usdc), address(router));
        assertEq(p2Allowance, 0);
        PitchEscrow.Review memory after_ = escrow.getReview(c.id);
        assertEq(uint8(after_.status), uint8(PitchEscrow.Status.Decided));
        assertEq(after_.accepted, accepted);

        ghostDecided += c.r.amount;
        ghostCuratorPaid += curatorUsdc;
        ghostSwapIn += swapIn;
        ghostFees += c.fee;
        if (accepted) ghostAcceptedCount++;
        else ghostRejectedCount++;
    }

    function _outBal(address tokenOut, address who) internal view returns (uint256) {
        return tokenOut == address(0) ? who.balance : out.balanceOf(who);
    }

    function _armReentry(uint8 reentrySeed, uint256 seed) internal {
        uint256 kind = reentrySeed % 5;
        if (kind == 0 || ids.length == 0) return;
        bytes32 target = ids[seed % ids.length];
        bytes memory payload;
        if (kind == 1) payload = abi.encodeCall(PitchEscrow.cancel, (target));
        else if (kind == 2) payload = abi.encodeCall(PitchEscrow.refund, (target));
        else if (kind == 3) payload = abi.encodeCall(PitchEscrow.sweep, (address(router)));
        else payload = abi.encodeCall(PitchEscrow.decide, (target, true, bytes32(uint256(1))));
        router.armReentry(address(escrow), payload, reentrySeed % 2 == 0);
    }

    /// @dev Curator or operator cancels a Pending review at any time; artist is refunded in full.
    function cancel(uint256 seed, bool byCurator) external {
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
        escrow.cancel(id);
        ghostRefunded += r.amount;
        calls[this.cancel.selector]++;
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

    /// @param beforeDeadline true: find a review still decidable; false: find one already refundable.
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
        MockPermit2 permit2 = new MockPermit2();
        MockRouter router = new MockRouter(IERC20(address(usdc)), permit2, new MockToken());
        vm.deal(address(router), type(uint128).max);
        escrow = new PitchEscrow(
            IERC20(address(usdc)), owner, operator, 1000, feeRecipient, address(router), address(permit2)
        );
        handler = new EscrowHandler(escrow, usdc, owner, operator, feeRecipient, router);
        targetContract(address(handler));
    }

    /// @dev Reports how many swap payouts succeeded vs fell back, so a run that never reached either is visible.
    function afterInvariant() public view {
        console2.log("decideWithSwap ok", handler.ghostSwapOk());
        console2.log("decideWithSwap fallback", handler.ghostSwapFallback());
        console2.log("decide via swap ghostSwapIn", handler.ghostSwapIn());
    }

    /// @dev Settled reviews are terminal: Decided reviews never flip, `accepted` is only ever set on Decided,
    ///      and the number of Decided reviews matches what the handler recorded.
    function invariant_statusConsistency() public view {
        uint256 decidedCount;
        uint256 acceptedCount;
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            PitchEscrow.Review memory r = escrow.getReview(handler.ids(i));
            assertTrue(r.status != PitchEscrow.Status.None, "opened id never returns to None");
            if (r.status == PitchEscrow.Status.Decided) {
                decidedCount++;
                if (r.accepted) acceptedCount++;
            } else {
                assertFalse(r.accepted, "accepted only on Decided");
            }
        }
        assertEq(decidedCount, handler.ghostAcceptedCount() + handler.ghostRejectedCount());
        assertEq(acceptedCount, handler.ghostAcceptedCount());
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

    /// @dev The escrow never pays out more than came in, never holds ETH, and never leaves an approval behind.
    function invariant_neverPaysOutMoreThanHeld() public view {
        uint256 outflow = handler.ghostCuratorPaid() + handler.ghostSwapIn() + handler.ghostFees()
            + handler.ghostRefunded() + handler.ghostSwept();
        assertLe(outflow, handler.ghostDeposited());
        assertEq(address(escrow).balance, 0);
        assertEq(usdc.allowance(address(escrow), address(handler.router())), 0);
        assertEq(usdc.allowance(address(escrow), address(handler.permit2())), 0);
    }

    function invariant_balanceCoversHeld() public view {
        assertGe(usdc.balanceOf(address(escrow)), escrow.totalHeld());
        assertEq(escrow.unallocated(), usdc.balanceOf(address(escrow)) - escrow.totalHeld());
    }

    /// @dev Custody conservation: every unit that came in is either still here or left through a tracked exit
    ///      (curator payout on decide, USDC swapped for the curator, platform fee, artist refund on cancel/expiry,
    ///      sweep).
    function invariant_conservation() public view {
        assertEq(
            usdc.balanceOf(address(escrow)),
            handler.ghostDeposited() - handler.ghostCuratorPaid() - handler.ghostSwapIn() - handler.ghostFees()
                - handler.ghostRefunded() - handler.ghostSwept()
        );
        assertEq(handler.ghostDecided(), handler.ghostCuratorPaid() + handler.ghostSwapIn() + handler.ghostFees());
        assertEq(usdc.balanceOf(address(handler.router())), handler.ghostSwapIn());
        assertEq(usdc.balanceOf(handler.sink()), handler.ghostSwept());
        assertEq(usdc.balanceOf(handler.feeRecipient()), handler.ghostFees());
    }

    /// @dev Fee is bounded by MAX_FEE_BPS of everything decided, and every Pending snapshot is within bounds.
    function invariant_feeBounded() public view {
        assertLe(handler.ghostFees() * 10_000, handler.ghostDecided() * escrow.MAX_FEE_BPS());
        assertLe(escrow.feeBps(), escrow.MAX_FEE_BPS());
        uint256 n = handler.idsLength();
        for (uint256 i; i < n; ++i) {
            assertLe(escrow.getReview(handler.ids(i)).feeBps, escrow.MAX_FEE_BPS());
        }
    }
}
