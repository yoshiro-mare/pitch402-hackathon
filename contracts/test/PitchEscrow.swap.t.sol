// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {PitchEscrow} from "../src/PitchEscrow.sol";
import {MockUSDC} from "./mocks/MockUSDC.sol";
import {MockToken, LeakyUSDC, MockPermit2, MockRouter, EthRejectingCurator} from "./mocks/MockSwap.sol";

/// @dev v4 `decideWithSwap`: outcome checks, USDC fallback, approvals, reentrancy and accounting.
contract PitchEscrowSwapTest is Test {
    PitchEscrow internal escrow;
    MockUSDC internal usdc;
    MockToken internal out;
    MockPermit2 internal permit2;
    MockRouter internal router;

    address internal owner = makeAddr("owner");
    address internal operator = makeAddr("operator");
    address internal artist = makeAddr("artist");
    address internal curator = makeAddr("curator");
    address internal stranger = makeAddr("stranger");
    address internal feeRecipient = makeAddr("feeRecipient");

    bytes32 internal constant ID = keccak256("submission-1");
    bytes32 internal constant ID2 = keccak256("submission-2");
    bytes32 internal constant FEEDBACK = keccak256("feedback: strong hook, mix is muddy in the low end");
    uint96 internal constant AMOUNT = 5_000_000; // 5 USDC
    uint16 internal constant FEE_BPS = 1000;
    uint96 internal constant FEE = 500_000;
    uint96 internal constant CURATOR_NET = AMOUNT - FEE; // 4.5 USDC
    uint256 internal constant RATE = 1e12; // mock: 1 USDC -> 1e18 out units
    uint256 internal constant EXPECTED_OUT = uint256(CURATOR_NET) * RATE / 1e6;
    uint40 internal deadline;

    event ReviewDecided(
        bytes32 indexed id,
        address indexed curator,
        bool indexed accepted,
        bytes32 feedbackHash,
        uint96 curatorAmount,
        uint96 fee
    );
    event SwapRouterUpdated(address indexed previousRouter, address indexed newRouter);
    event CuratorPaidInToken(
        bytes32 indexed id, address indexed curator, address indexed tokenOut, uint96 usdcIn, uint256 amountOut
    );
    event PayoutSwapFailed(bytes32 indexed id, bytes reason);

    function setUp() public {
        vm.warp(1_750_000_000);
        _deploy(new MockUSDC(), true);
    }

    // ---------------------------------------------------------------- helpers

    function _deploy(MockUSDC token, bool withPermit2) internal {
        usdc = token;
        out = new MockToken();
        permit2 = new MockPermit2();
        router = new MockRouter(IERC20(address(usdc)), permit2, out);
        vm.deal(address(router), 1_000_000 ether);
        escrow = new PitchEscrow(
            IERC20(address(usdc)),
            owner,
            operator,
            FEE_BPS,
            feeRecipient,
            address(router),
            withPermit2 ? address(permit2) : address(0)
        );
        deadline = uint40(block.timestamp + 72 hours);
    }

    function _open(bytes32 id, uint96 amount, address cur) internal {
        usdc.mint(address(escrow), amount);
        vm.prank(operator);
        escrow.open(id, artist, cur, amount, deadline);
    }

    function _swapParams(address tokenOut, uint256 amountIn, address recipient, uint256 minOut)
        internal
        pure
        returns (PitchEscrow.PayoutSwap memory)
    {
        return PitchEscrow.PayoutSwap({
            tokenOut: tokenOut,
            minOut: minOut,
            routerCalldata: abi.encodeCall(MockRouter.swap, (tokenOut, amountIn, recipient))
        });
    }

    function _decideWithSwap(bytes32 id, PitchEscrow.PayoutSwap memory s) internal {
        vm.prank(operator);
        escrow.decideWithSwap(id, true, FEEDBACK, s);
    }

    function _assertAllowancesZero() internal view {
        assertEq(usdc.allowance(address(escrow), address(router)), 0, "router allowance");
        assertEq(usdc.allowance(address(escrow), address(permit2)), 0, "permit2 erc20 allowance");
        (uint160 amt,,) = permit2.allowance(address(escrow), address(usdc), address(router));
        assertEq(amt, 0, "permit2 allowance");
    }

    function _bal(address token, address who) internal view returns (uint256) {
        return token == address(0) ? who.balance : IERC20(token).balanceOf(who);
    }

    /// @dev Expect fallback: curator paid curatorAmount in USDC, fee in USDC, nothing to the router.
    function _assertFallback(address cur, address tokenOut, uint256 outBefore) internal view {
        assertEq(usdc.balanceOf(cur), CURATOR_NET, "curator paid in USDC");
        assertEq(usdc.balanceOf(feeRecipient), FEE, "fee in USDC");
        assertEq(usdc.balanceOf(address(router)), 0, "router kept nothing");
        assertEq(_bal(tokenOut, cur), outBefore, "no tokenOut delivered");
        assertEq(escrow.totalHeld(), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(uint8(escrow.getReview(ID).status), uint8(PitchEscrow.Status.Decided));
        _assertAllowancesZero();
    }

    function _failReason(Vm.Log[] memory logs) internal view returns (bool found, bytes memory reason) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(escrow) && logs[i].topics[0] == PayoutSwapFailed.selector) {
                return (true, abi.decode(logs[i].data, (bytes)));
            }
        }
    }

    function _countSwapped(Vm.Log[] memory logs) internal view returns (uint256 n) {
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(escrow) && logs[i].topics[0] == CuratorPaidInToken.selector) n++;
        }
    }

    // ---------------------------------------------------------------- config

    function test_constructor_setsSwapConfigAndEmits() public {
        vm.expectEmit();
        emit SwapRouterUpdated(address(0), address(router));
        PitchEscrow e = new PitchEscrow(
            IERC20(address(usdc)), owner, operator, FEE_BPS, feeRecipient, address(router), address(permit2)
        );
        assertEq(e.swapRouter(), address(router));
        assertEq(e.permit2(), address(permit2));
    }

    function test_constructor_rejectsBadRouter() public {
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.InvalidSwapRouter.selector, address(usdc)));
        new PitchEscrow(IERC20(address(usdc)), owner, operator, FEE_BPS, feeRecipient, address(usdc), address(permit2));
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.InvalidSwapRouter.selector, address(permit2)));
        new PitchEscrow(
            IERC20(address(usdc)), owner, operator, FEE_BPS, feeRecipient, address(permit2), address(permit2)
        );
    }

    function test_setSwapRouter_ownerOnlyAndEmits() public {
        address r2 = makeAddr("router2");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        escrow.setSwapRouter(r2);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, operator));
        escrow.setSwapRouter(r2);

        vm.expectEmit(address(escrow));
        emit SwapRouterUpdated(address(router), r2);
        vm.prank(owner);
        escrow.setSwapRouter(r2);
        assertEq(escrow.swapRouter(), r2);

        vm.expectEmit(address(escrow));
        emit SwapRouterUpdated(r2, address(0));
        vm.prank(owner);
        escrow.setSwapRouter(address(0));
        assertEq(escrow.swapRouter(), address(0));
    }

    function test_setSwapRouter_rejectsUsdcSelfAndPermit2() public {
        address[3] memory bad = [address(usdc), address(escrow), address(permit2)];
        for (uint256 i; i < bad.length; ++i) {
            vm.prank(owner);
            vm.expectRevert(abi.encodeWithSelector(PitchEscrow.InvalidSwapRouter.selector, bad[i]));
            escrow.setSwapRouter(bad[i]);
        }
    }

    function test_noReceive_escrowRejectsEth() public {
        vm.deal(stranger, 1 ether);
        vm.prank(stranger);
        (bool ok,) = address(escrow).call{value: 1 ether}("");
        assertFalse(ok);
    }

    // ---------------------------------------------------------------- operator errors (whole call reverts)

    function test_decideWithSwap_revertsWhenSwapsDisabled() public {
        _open(ID, AMOUNT, curator);
        vm.prank(owner);
        escrow.setSwapRouter(address(0));
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.SwapsDisabled.selector);
        escrow.decideWithSwap(ID, true, FEEDBACK, _swapParams(address(out), CURATOR_NET, curator, 1));
        assertEq(uint8(escrow.getReview(ID).status), uint8(PitchEscrow.Status.Pending));
        // `decide` still works with swaps disabled.
        vm.prank(operator);
        escrow.decide(ID, true, FEEDBACK);
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
    }

    function test_decideWithSwap_revertsOnUsdcTokenOut() public {
        _open(ID, AMOUNT, curator);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.InvalidTokenOut.selector);
        escrow.decideWithSwap(ID, true, FEEDBACK, _swapParams(address(usdc), CURATOR_NET, curator, 1));
    }

    function test_decideWithSwap_revertsOnZeroMinOut() public {
        _open(ID, AMOUNT, curator);
        vm.prank(operator);
        vm.expectRevert(PitchEscrow.ZeroMinOut.selector);
        escrow.decideWithSwap(ID, true, FEEDBACK, _swapParams(address(out), CURATOR_NET, curator, 0));
    }

    function test_decideWithSwap_sameChecksAsDecide() public {
        PitchEscrow.PayoutSwap memory s = _swapParams(address(out), CURATOR_NET, curator, 1);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.decideWithSwap(ID, true, FEEDBACK, s);

        _open(ID, AMOUNT, curator);
        vm.prank(stranger);
        vm.expectRevert(PitchEscrow.NotOperator.selector);
        escrow.decideWithSwap(ID, true, FEEDBACK, s);
        vm.prank(curator);
        vm.expectRevert(PitchEscrow.NotOperator.selector);
        escrow.decideWithSwap(ID, true, FEEDBACK, s);

        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.EmptyFeedback.selector, ID));
        escrow.decideWithSwap(ID, true, bytes32(0), s);

        vm.warp(deadline + 1);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.DeadlinePassed.selector, ID));
        escrow.decideWithSwap(ID, true, FEEDBACK, s);
    }

    function test_decideWithSwap_atExactDeadline() public {
        _open(ID, AMOUNT, curator);
        vm.warp(deadline);
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, EXPECTED_OUT));
        assertEq(out.balanceOf(curator), EXPECTED_OUT);
    }

    function test_decideWithSwap_revertsOnDoubleSettle() public {
        _open(ID, AMOUNT, curator);
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, 1));
        PitchEscrow.PayoutSwap memory s = _swapParams(address(out), CURATOR_NET, curator, 1);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.decideWithSwap(ID, true, FEEDBACK, s);
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.decide(ID, true, FEEDBACK);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.refund(ID);
        vm.prank(curator);
        vm.expectRevert(abi.encodeWithSelector(PitchEscrow.NotPending.selector, ID));
        escrow.cancel(ID);
    }

    function test_executePayoutSwap_onlySelf() public {
        _open(ID, AMOUNT, curator);
        PitchEscrow.PayoutSwap memory s = _swapParams(address(out), CURATOR_NET, curator, 1);
        address[3] memory callers = [stranger, operator, owner];
        for (uint256 i; i < callers.length; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(PitchEscrow.OnlySelf.selector);
            escrow.executePayoutSwap(curator, CURATOR_NET, s);
        }
    }

    // ---------------------------------------------------------------- honest swaps

    function test_decideWithSwap_erc20Out_direct() public {
        _open(ID, AMOUNT, curator);
        PitchEscrow.PayoutSwap memory s = _swapParams(address(out), CURATOR_NET, curator, EXPECTED_OUT);

        vm.expectEmit(address(escrow));
        emit ReviewDecided(ID, curator, true, FEEDBACK, CURATOR_NET, FEE);
        vm.expectEmit(address(escrow));
        emit CuratorPaidInToken(ID, curator, address(out), CURATOR_NET, EXPECTED_OUT);
        _decideWithSwap(ID, s);

        assertEq(out.balanceOf(curator), EXPECTED_OUT);
        assertEq(usdc.balanceOf(curator), 0);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
        assertEq(usdc.balanceOf(address(router)), CURATOR_NET);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalHeld(), 0);
        PitchEscrow.Review memory r = escrow.getReview(ID);
        assertEq(uint8(r.status), uint8(PitchEscrow.Status.Decided));
        assertTrue(r.accepted);
        _assertAllowancesZero();
    }

    function test_decideWithSwap_erc20Out_viaPermit2() public {
        router.configure(MockRouter.Mode.Honest, true, RATE, 0);
        _open(ID, AMOUNT, curator);
        vm.expectEmit(address(escrow));
        emit CuratorPaidInToken(ID, curator, address(out), CURATOR_NET, EXPECTED_OUT);
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, EXPECTED_OUT));
        assertEq(out.balanceOf(curator), EXPECTED_OUT);
        assertEq(usdc.balanceOf(address(router)), CURATOR_NET);
        _assertAllowancesZero();
    }

    function test_decideWithSwap_nativeOut() public {
        _open(ID, AMOUNT, curator);
        uint256 before = curator.balance;
        vm.expectEmit(address(escrow));
        emit CuratorPaidInToken(ID, curator, address(0), CURATOR_NET, EXPECTED_OUT);
        _decideWithSwap(ID, _swapParams(address(0), CURATOR_NET, curator, EXPECTED_OUT));
        assertEq(curator.balance - before, EXPECTED_OUT);
        assertEq(usdc.balanceOf(curator), 0);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
        assertEq(address(escrow).balance, 0);
        _assertAllowancesZero();
    }

    function test_decideWithSwap_rejectKeepsSamePayout() public {
        _open(ID, AMOUNT, curator);
        vm.expectEmit(address(escrow));
        emit ReviewDecided(ID, curator, false, FEEDBACK, CURATOR_NET, FEE);
        vm.prank(operator);
        escrow.decideWithSwap(ID, false, FEEDBACK, _swapParams(address(out), CURATOR_NET, curator, EXPECTED_OUT));
        assertEq(out.balanceOf(curator), EXPECTED_OUT);
        assertFalse(escrow.getReview(ID).accepted);
    }

    function test_decideWithSwap_withoutPermit2_directWorks() public {
        _deploy(new MockUSDC(), false);
        _open(ID, AMOUNT, curator);
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, EXPECTED_OUT));
        assertEq(out.balanceOf(curator), EXPECTED_OUT);
        assertEq(usdc.allowance(address(escrow), address(router)), 0);
    }

    function test_decideWithSwap_withoutPermit2_permit2RouterFallsBack() public {
        _deploy(new MockUSDC(), false);
        router.configure(MockRouter.Mode.Honest, true, RATE, 0);
        _open(ID, AMOUNT, curator);
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, EXPECTED_OUT));
        _assertFallback(curator, address(out), 0);
    }

    function test_decideWithSwap_zeroFee() public {
        vm.prank(owner);
        escrow.setFee(0, feeRecipient);
        _open(ID, AMOUNT, curator);
        uint256 expected = uint256(AMOUNT) * RATE / 1e6;
        vm.expectEmit(address(escrow));
        emit CuratorPaidInToken(ID, curator, address(out), AMOUNT, expected);
        _decideWithSwap(ID, _swapParams(address(out), AMOUNT, curator, expected));
        assertEq(usdc.balanceOf(feeRecipient), 0);
        assertEq(out.balanceOf(curator), expected);
    }

    /// @dev Router pulls only half (leaving allowance behind), via Permit2. Unspent half goes to the curator in
    ///      USDC; every allowance ends at zero.
    function test_decideWithSwap_partialPullViaPermit2_refundsRestAndClearsAllowances() public {
        router.configure(MockRouter.Mode.PullHalf, true, RATE, 0);
        _open(ID, AMOUNT, curator);
        uint96 half = CURATOR_NET / 2;
        uint256 outHalf = uint256(half) * RATE / 1e6;
        vm.expectEmit(address(escrow));
        emit CuratorPaidInToken(ID, curator, address(out), half, outHalf);
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, outHalf));
        assertEq(usdc.balanceOf(curator), CURATOR_NET - half);
        assertEq(out.balanceOf(curator), outHalf);
        assertEq(usdc.balanceOf(address(router)), half);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        _assertAllowancesZero();
    }

    function test_decideWithSwap_partialPullDirect_clearsAllowance() public {
        router.configure(MockRouter.Mode.PullHalf, false, RATE, 0);
        _open(ID, AMOUNT, curator);
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, 1));
        assertEq(usdc.balanceOf(curator), CURATOR_NET - CURATOR_NET / 2);
        _assertAllowancesZero();
    }

    // ---------------------------------------------------------------- misbehaving routers -> USDC fallback

    function test_fallback_routerPullsMoreThanAllowance() public {
        router.configure(MockRouter.Mode.PullMore, false, RATE, 1);
        _open(ID, AMOUNT, curator);
        usdc.mint(address(escrow), 1_000_000); // stray funds the router would like to take
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, 1));
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.balanceOf(address(escrow)), 1_000_000, "stray untouched");
        assertEq(escrow.unallocated(), 1_000_000);
        _assertAllowancesZero();
    }

    function test_fallback_routerPullsMoreThanCuratorAmount_viaPermit2() public {
        router.configure(MockRouter.Mode.PullMore, true, RATE, 1);
        _open(ID, AMOUNT, curator);
        vm.recordLogs();
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, 1));
        (bool found,) = _failReason(vm.getRecordedLogs());
        assertTrue(found);
        _assertFallback(curator, address(out), 0);
    }

    /// @dev With a token that lets the router bypass the allowance, the escrow's own spent <= curatorAmount check
    ///      is what stops it. Another review's held funds stay intact.
    function test_fallback_routerTakesMoreThanCuratorAmount_outcomeCheck() public {
        _deploy(new LeakyUSDC(), true);
        router.configure(MockRouter.Mode.StealMore, false, RATE, 1_000_000);
        _open(ID, AMOUNT, curator);
        _open(ID2, AMOUNT, curator);
        vm.recordLogs();
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, 1));
        (bool found, bytes memory reason) = _failReason(vm.getRecordedLogs());
        assertTrue(found);
        assertEq(
            reason,
            abi.encodeWithSelector(PitchEscrow.SwapOverspent.selector, uint256(CURATOR_NET) + 1_000_000, CURATOR_NET)
        );
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(escrow.totalHeld(), AMOUNT);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
        assertEq(out.balanceOf(curator), 0);
        _assertAllowancesZero();
    }

    function test_fallback_routerPaysLessThanMinOut() public {
        router.configure(MockRouter.Mode.PayLess, false, RATE, 0);
        _open(ID, AMOUNT, curator);
        vm.expectEmit(address(escrow));
        emit ReviewDecided(ID, curator, true, FEEDBACK, CURATOR_NET, FEE);
        vm.expectEmit(address(escrow));
        emit PayoutSwapFailed(
            ID, abi.encodeWithSelector(PitchEscrow.SwapOutputTooLow.selector, EXPECTED_OUT / 2, EXPECTED_OUT)
        );
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, EXPECTED_OUT));
        _assertFallback(curator, address(out), 0);
    }

    function test_fallback_routerPaysNothing_native() public {
        router.configure(MockRouter.Mode.PayNothing, false, RATE, 0);
        _open(ID, AMOUNT, curator);
        uint256 ethBefore = curator.balance;
        _decideWithSwap(ID, _swapParams(address(0), CURATOR_NET, curator, 1));
        _assertFallback(curator, address(0), ethBefore);
    }

    function test_fallback_routerReverts() public {
        router.configure(MockRouter.Mode.Revert, false, RATE, 0);
        _open(ID, AMOUNT, curator);
        vm.expectEmit(address(escrow));
        emit PayoutSwapFailed(
            ID,
            abi.encodeWithSelector(
                PitchEscrow.RouterCallFailed.selector, abi.encodeWithSelector(MockRouter.RouterSaysNo.selector)
            )
        );
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, 1));
        _assertFallback(curator, address(out), 0);
    }

    function test_fallback_routerNotAContract() public {
        vm.prank(owner);
        escrow.setSwapRouter(makeAddr("eoaRouter"));
        _open(ID, AMOUNT, curator);
        // A call to an EOA "succeeds" with no effect; the outcome check catches it.
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, 1));
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(usdc.allowance(address(escrow), makeAddr("eoaRouter")), 0);
    }

    function test_fallback_routerBurnsAllGas() public {
        router.configure(MockRouter.Mode.GasBurn, false, RATE, 0);
        _open(ID, AMOUNT, curator);
        PitchEscrow.PayoutSwap memory s = _swapParams(address(out), CURATOR_NET, curator, 1);
        vm.recordLogs();
        vm.prank(operator);
        escrow.decideWithSwap{gas: 2_000_000}(ID, true, FEEDBACK, s);
        (bool found, bytes memory reason) = _failReason(vm.getRecordedLogs());
        assertTrue(found);
        // The router's own call ran out of gas; the self-call kept 1/64 and reported it.
        assertEq(reason, abi.encodeWithSelector(PitchEscrow.RouterCallFailed.selector, bytes("")));
        _assertFallback(curator, address(out), 0);
    }

    function test_fallback_revertBombIsTruncated() public {
        router.configure(MockRouter.Mode.RevertBomb, false, RATE, 0);
        _open(ID, AMOUNT, curator);
        vm.recordLogs();
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, 1));
        (bool found, bytes memory reason) = _failReason(vm.getRecordedLogs());
        assertTrue(found);
        assertEq(reason.length, escrow.MAX_REASON_BYTES());
        _assertFallback(curator, address(out), 0);
    }

    function test_fallback_curatorRejectsEth() public {
        EthRejectingCurator c = new EthRejectingCurator();
        _open(ID, AMOUNT, address(c));
        _decideWithSwap(ID, _swapParams(address(0), CURATOR_NET, address(c), 1));
        assertEq(usdc.balanceOf(address(c)), CURATOR_NET);
        assertEq(address(c).balance, 0);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
        _assertAllowancesZero();
    }

    function test_fallback_routerSendsEthToEscrow() public {
        router.configure(MockRouter.Mode.PayToEscrow, false, RATE, 0);
        _open(ID, AMOUNT, curator);
        uint256 ethBefore = curator.balance;
        _decideWithSwap(ID, _swapParams(address(0), CURATOR_NET, curator, 1));
        assertEq(address(escrow).balance, 0);
        _assertFallback(curator, address(0), ethBefore);
    }

    function test_fallback_deliversToWrongRecipient() public {
        _open(ID, AMOUNT, curator);
        // Calldata pays a stranger: the curator's balance does not rise, so the swap is undone.
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, stranger, 1));
        assertEq(out.balanceOf(stranger), 0);
        _assertFallback(curator, address(out), 0);
    }

    function test_fallback_tokenOutNotAContract() public {
        _open(ID, AMOUNT, curator);
        address bogus = makeAddr("bogusToken");
        PitchEscrow.PayoutSwap memory s = PitchEscrow.PayoutSwap({
            tokenOut: bogus,
            minOut: 1,
            routerCalldata: abi.encodeCall(MockRouter.swap, (address(out), CURATOR_NET, curator))
        });
        _decideWithSwap(ID, s);
        _assertFallback(curator, address(out), 0);
    }

    function test_insufficientGasForSwap_revertsWholeCall() public {
        _open(ID, AMOUNT, curator);
        PitchEscrow.PayoutSwap memory s = _swapParams(address(out), CURATOR_NET, curator, 1);
        vm.prank(operator);
        (bool ok,) =
            address(escrow).call{gas: 120_000}(abi.encodeCall(PitchEscrow.decideWithSwap, (ID, true, FEEDBACK, s)));
        assertFalse(ok);
        assertEq(uint8(escrow.getReview(ID).status), uint8(PitchEscrow.Status.Pending));
        assertEq(escrow.totalHeld(), AMOUNT);
    }

    // ---------------------------------------------------------------- reentrancy from the router

    function _reentryCase(bytes memory payload) internal {
        router.armReentry(address(escrow), payload, false);
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, EXPECTED_OUT));
        assertFalse(router.lastReentryOk());
        assertEq(
            router.lastReentryData(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector)
        );
        // The swap itself went through; the other review is untouched.
        assertEq(out.balanceOf(curator), EXPECTED_OUT);
        assertEq(uint8(escrow.getReview(ID2).status), uint8(PitchEscrow.Status.Pending));
        assertEq(escrow.totalHeld(), AMOUNT);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
    }

    function _setupReentry() internal {
        _open(ID, AMOUNT, curator);
        _open(ID2, AMOUNT, curator);
        // Give the router every role so only the reentrancy lock can stop it.
        vm.prank(owner);
        escrow.setOperator(address(router));
        vm.prank(owner);
        escrow.transferOwnership(address(router));
        router.exec(address(escrow), abi.encodeCall(Ownable2StepLike.acceptOwnership, ()));
        assertEq(escrow.owner(), address(router));
        operator = address(router);
    }

    function test_reentry_decide() public {
        _setupReentry();
        _reentryCase(abi.encodeCall(PitchEscrow.decide, (ID2, true, FEEDBACK)));
    }

    function test_reentry_decideWithSwap() public {
        _setupReentry();
        _reentryCase(
            abi.encodeCall(
                PitchEscrow.decideWithSwap,
                (ID2, true, FEEDBACK, _swapParams(address(out), CURATOR_NET, address(router), 1))
            )
        );
    }

    function test_reentry_cancel() public {
        _setupReentry();
        _reentryCase(abi.encodeCall(PitchEscrow.cancel, (ID2)));
    }

    function test_reentry_refund() public {
        _setupReentry();
        _reentryCase(abi.encodeCall(PitchEscrow.refund, (ID2)));
    }

    function test_reentry_sweep() public {
        _setupReentry();
        usdc.mint(address(escrow), 0); // nothing stray; the lock fires before any balance check
        _reentryCase(abi.encodeCall(PitchEscrow.sweep, (address(router))));
    }

    function test_reentry_open() public {
        _setupReentry();
        _reentryCase(abi.encodeCall(PitchEscrow.open, (keccak256("x"), artist, curator, 1, deadline)));
    }

    function test_reentry_executePayoutSwapFromRouter() public {
        _open(ID, AMOUNT, curator);
        _open(ID2, AMOUNT, curator);
        router.armReentry(
            address(escrow),
            abi.encodeCall(
                PitchEscrow.executePayoutSwap,
                (address(router), AMOUNT, _swapParams(address(out), AMOUNT, address(router), 1))
            ),
            false
        );
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, EXPECTED_OUT));
        assertEq(router.lastReentryData(), abi.encodeWithSelector(PitchEscrow.OnlySelf.selector));
        assertEq(escrow.totalHeld(), AMOUNT);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
    }

    function test_reentry_bubbledFallsBackToUsdc() public {
        _setupReentry();
        router.armReentry(address(escrow), abi.encodeCall(PitchEscrow.cancel, (ID2)), true);
        _decideWithSwap(ID, _swapParams(address(out), CURATOR_NET, curator, 1));
        assertEq(usdc.balanceOf(curator), CURATOR_NET);
        assertEq(out.balanceOf(curator), 0);
        assertEq(uint8(escrow.getReview(ID2).status), uint8(PitchEscrow.Status.Pending));
        _assertAllowancesZero();
    }

    // ---------------------------------------------------------------- gas

    function test_gas_decideVsDecideWithSwap() public {
        _open(ID, AMOUNT, curator);
        _open(ID2, AMOUNT, curator);
        vm.prank(operator);
        uint256 g0 = gasleft();
        escrow.decide(ID, true, FEEDBACK);
        uint256 gDecide = g0 - gasleft();
        PitchEscrow.PayoutSwap memory s = _swapParams(address(out), CURATOR_NET, curator, 1);
        vm.prank(operator);
        g0 = gasleft();
        escrow.decideWithSwap(ID2, true, FEEDBACK, s);
        uint256 gSwap = g0 - gasleft();
        console2.log("gas decide (mock USDC)", gDecide);
        console2.log("gas decideWithSwap (mock router, Permit2 path on)", gSwap);
    }

    // ---------------------------------------------------------------- fuzz

    /// @dev Honest swaps over the full amount and fee domain: fee exact in USDC, router takes exactly the curator
    ///      share, curator receives at least minOut, allowances end at zero, nothing left behind.
    function testFuzz_decideWithSwap_honest(uint96 amount, uint256 bps, uint256 rate, bool viaPermit2, bool native)
        public
    {
        amount = uint96(bound(amount, 1, type(uint96).max));
        bps = bound(bps, 0, escrow.MAX_FEE_BPS());
        rate = bound(rate, 1e6, 1e15); // >= 1 out unit per USDC unit so minOut >= 1 always holds
        vm.prank(owner);
        escrow.setFee(uint16(bps), feeRecipient);
        router.configure(MockRouter.Mode.Honest, viaPermit2, rate, 0);
        vm.deal(address(router), type(uint128).max);
        address tokenOut = native ? address(0) : address(out);
        uint256 outBefore = _bal(tokenOut, curator);

        _open(ID, amount, curator);
        uint96 fee = uint96(uint256(amount) * bps / 10_000);
        uint96 net = amount - fee;
        uint256 expectedOut = uint256(net) * rate / 1e6;
        vm.assume(expectedOut > 0);
        _decideWithSwap(ID, _swapParams(tokenOut, net, curator, expectedOut));

        assertEq(usdc.balanceOf(feeRecipient), fee);
        assertEq(usdc.balanceOf(address(router)), net);
        assertEq(usdc.balanceOf(curator), 0);
        assertEq(_bal(tokenOut, curator) - outBefore, expectedOut);
        assertEq(usdc.balanceOf(address(escrow)), 0);
        assertEq(escrow.totalHeld(), 0);
        _assertAllowancesZero();
    }

    /// @dev Any router behaviour, amount, fee, minOut: the fee is exact in USDC; the curator share is fully
    ///      accounted for as (USDC to curator) + (USDC to router) and never more; on fallback the curator gets the
    ///      whole share in USDC; held funds of another review and stray funds never move.
    function testFuzz_decideWithSwap_anyRouter(
        uint96 amount,
        uint256 bps,
        uint8 modeSeed,
        bool viaPermit2,
        bool native,
        uint256 minOut,
        uint96 otherHeld,
        uint96 stray
    ) public {
        amount = uint96(bound(amount, 1, type(uint64).max));
        otherHeld = uint96(bound(otherHeld, 1, type(uint64).max));
        stray = uint96(bound(stray, 0, type(uint64).max));
        bps = bound(bps, 0, escrow.MAX_FEE_BPS());
        MockRouter.Mode mode = MockRouter.Mode(bound(modeSeed, 0, 9));
        if (mode == MockRouter.Mode.GasBurn) mode = MockRouter.Mode.Revert; // covered by its own test
        if (mode == MockRouter.Mode.StealMore) mode = MockRouter.Mode.PullMore; // needs LeakyUSDC
        vm.prank(owner);
        escrow.setFee(uint16(bps), feeRecipient);
        router.configure(mode, viaPermit2, RATE, 7);
        vm.deal(address(router), type(uint128).max);
        address tokenOut = native ? address(0) : address(out);

        _open(ID, amount, curator);
        _open(ID2, otherHeld, artist);
        usdc.mint(address(escrow), stray);
        uint96 fee = uint96(uint256(amount) * bps / 10_000);
        uint96 net = amount - fee;
        minOut = bound(minOut, 1, uint256(net) * RATE / 1e6 + 1);
        uint256 outBefore = _bal(tokenOut, curator);

        vm.recordLogs();
        _decideWithSwap(ID, _swapParams(tokenOut, net, curator, minOut));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        (bool failed,) = _failReason(logs);
        assertTrue(failed != (_countSwapped(logs) == 1), "exactly one outcome event");

        uint256 toCurator = usdc.balanceOf(curator);
        uint256 toRouter = usdc.balanceOf(address(router));
        assertEq(usdc.balanceOf(feeRecipient), fee, "fee exact, in USDC");
        assertEq(toCurator + toRouter, net, "curator share fully accounted");
        assertEq(usdc.balanceOf(address(escrow)), uint256(otherHeld) + stray, "held + stray untouched");
        assertEq(escrow.totalHeld(), otherHeld);
        assertEq(escrow.unallocated(), stray);
        if (failed) {
            assertEq(toCurator, net, "fallback pays full share in USDC");
            assertEq(_bal(tokenOut, curator), outBefore);
        } else {
            assertGe(_bal(tokenOut, curator) - outBefore, minOut);
        }
        _assertAllowancesZero();
    }
}

interface Ownable2StepLike {
    function acceptOwnership() external;
}
