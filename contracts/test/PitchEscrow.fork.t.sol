// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console2} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PitchEscrow, IPermit2} from "../src/PitchEscrow.sol";

/// @dev Uniswap v3 SwapRouter02 (IV3SwapRouter): no deadline field in the struct.
interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

interface IUniversalRouter {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

/// @dev Real Base Sepolia, pinned block. Skipped unless BASE_SEPOLIA_RPC_URL is set:
///      BASE_SEPOLIA_RPC_URL=https://sepolia.base.org forge test --match-contract Fork -vv
///      Addresses verified with `cast code` on 84532 (2026-12-05); pool token0/token1/fee read onchain.
contract PitchEscrowForkTest is Test {
    address internal constant USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    address internal constant WETH = 0x4200000000000000000000000000000000000006;
    address internal constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address internal constant SWAP_ROUTER_02 = 0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4;
    address internal constant UNIVERSAL_ROUTER = 0x8702463e73f74d0b6765aBceb314Ef07aCb92650; // v2.1.2
    address internal constant POOL_USDC_WETH_3000 = 0x46880b404CD35c165EDdefF7421019F8dD25F4Ad;
    uint24 internal constant FEE_TIER = 3000;
    uint256 internal constant DEFAULT_FORK_BLOCK = 67_952_000;

    /// @dev Universal Router command bytes and recipient sentinel (Commands.sol, ActionConstants.sol).
    bytes1 internal constant V3_SWAP_EXACT_IN = 0x00;
    bytes1 internal constant UNWRAP_WETH = 0x0c;
    address internal constant UR_ADDRESS_THIS = address(2);

    bytes32 internal constant ID = keccak256("fork-review-1");
    bytes32 internal constant ID2 = keccak256("fork-review-2");
    bytes32 internal constant FEEDBACK = keccak256("fork feedback");
    uint96 internal constant AMOUNT = 2_000_000; // 2 USDC, the default review price
    uint96 internal constant FEE = 200_000;
    uint96 internal constant NET = AMOUNT - FEE;

    bool internal forked;
    PitchEscrow internal escrow;
    IERC20 internal usdc = IERC20(USDC);
    address internal owner = makeAddr("owner");
    address internal operator = makeAddr("operator");
    address internal artist = makeAddr("artist");
    address internal curator = makeAddr("curator");
    address internal feeRecipient = makeAddr("feeRecipient");

    event CuratorPaidInToken(
        bytes32 indexed id, address indexed curator, address indexed tokenOut, uint96 usdcIn, uint256 amountOut
    );
    event PayoutSwapFailed(bytes32 indexed id, bytes reason);

    modifier onlyFork() {
        if (!forked) {
            vm.skip(true);
            return;
        }
        _;
    }

    function setUp() public {
        string memory rpc = vm.envOr("BASE_SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc, vm.envOr("BASE_SEPOLIA_FORK_BLOCK", DEFAULT_FORK_BLOCK));
        forked = true;
        assertEq(block.chainid, 84532, "not Base Sepolia");
        assertGt(USDC.code.length, 0);
        assertGt(PERMIT2.code.length, 0);
        assertGt(SWAP_ROUTER_02.code.length, 0);
        assertGt(UNIVERSAL_ROUTER.code.length, 0);

        escrow = new PitchEscrow(usdc, owner, operator, 1000, feeRecipient, SWAP_ROUTER_02, PERMIT2);
        _fundAndOpen(ID);
        _fundAndOpen(ID2);
    }

    function _fundAndOpen(bytes32 id) internal {
        deal(USDC, address(escrow), usdc.balanceOf(address(escrow)) + AMOUNT);
        vm.prank(operator);
        escrow.open(id, artist, curator, AMOUNT, uint40(block.timestamp + 72 hours));
    }

    /// @dev Server-side quote stand-in: simulate the same pool swap from a scratch address, then roll back.
    function _quoteUsdcToWeth(uint256 amountIn) internal returns (uint256 quoted) {
        uint256 snap = vm.snapshotState();
        address q = makeAddr("quoter");
        deal(USDC, q, amountIn);
        vm.startPrank(q);
        usdc.approve(SWAP_ROUTER_02, amountIn);
        quoted = ISwapRouter02(SWAP_ROUTER_02)
            .exactInputSingle(ISwapRouter02.ExactInputSingleParams(USDC, WETH, FEE_TIER, q, amountIn, 0, 0));
        vm.stopPrank();
        vm.revertToState(snap);
    }

    /// @dev What the server builds for SwapRouter02: exactInputSingle, recipient = curator.
    function _swapRouter02Calldata(uint256 amountIn, uint256 minOut) internal view returns (bytes memory) {
        return abi.encodeCall(
            ISwapRouter02.exactInputSingle,
            (ISwapRouter02.ExactInputSingleParams(USDC, WETH, FEE_TIER, curator, amountIn, minOut, 0))
        );
    }

    /// @dev What the server builds for Universal Router 2.1.x: V3_SWAP_EXACT_IN (payer = escrow via Permit2,
    ///      output WETH kept in the router) then UNWRAP_WETH to the curator as native ETH.
    ///      V3_SWAP_EXACT_IN input = abi.encode(recipient, amountIn, amountOutMin, path, payerIsUser,
    ///      uint256[] minHopPriceX36); an empty array disables the per-hop check.
    function _universalRouterCalldata(uint256 amountIn, uint256 minOut) internal view returns (bytes memory) {
        bytes memory commands = abi.encodePacked(V3_SWAP_EXACT_IN, UNWRAP_WETH);
        bytes[] memory inputs = new bytes[](2);
        inputs[0] = abi.encode(
            UR_ADDRESS_THIS, amountIn, minOut, abi.encodePacked(USDC, FEE_TIER, WETH), true, new uint256[](0)
        );
        inputs[1] = abi.encode(curator, minOut);
        return abi.encodeCall(IUniversalRouter.execute, (commands, inputs, block.timestamp + 600));
    }

    function _assertAllowancesZero(address router) internal view {
        assertEq(usdc.allowance(address(escrow), router), 0, "router allowance");
        assertEq(usdc.allowance(address(escrow), PERMIT2), 0, "permit2 erc20 allowance");
        (uint160 amt,,) = IPermit2(PERMIT2).allowance(address(escrow), USDC, router);
        assertEq(amt, 0, "permit2 allowance");
    }

    function test_fork_poolIsUsdcWeth3000() public onlyFork {
        (bool ok0, bytes memory t0) = POOL_USDC_WETH_3000.staticcall(abi.encodeWithSignature("token0()"));
        (bool ok1, bytes memory t1) = POOL_USDC_WETH_3000.staticcall(abi.encodeWithSignature("token1()"));
        assertTrue(ok0 && ok1);
        assertEq(abi.decode(t0, (address)), USDC);
        assertEq(abi.decode(t1, (address)), WETH);
        console2.log("pool USDC depth", usdc.balanceOf(POOL_USDC_WETH_3000));
    }

    function test_fork_swapRouter02_curatorPaidInWeth() public onlyFork {
        uint256 quoted = _quoteUsdcToWeth(NET);
        assertGt(quoted, 0);
        uint256 minOut = quoted * 99 / 100;
        PitchEscrow.PayoutSwap memory s = PitchEscrow.PayoutSwap({
            tokenOut: WETH, minOut: minOut, routerCalldata: _swapRouter02Calldata(NET, minOut)
        });

        vm.recordLogs();
        vm.prank(operator);
        uint256 g0 = gasleft();
        escrow.decideWithSwap(ID, true, FEEDBACK, s);
        console2.log("gas decideWithSwap SwapRouter02 -> WETH", g0 - gasleft());

        uint256 got = IERC20(WETH).balanceOf(curator);
        console2.log("quoted WETH", quoted);
        console2.log("curator WETH", got);
        assertGe(got, minOut);
        assertEq(got, quoted, "same block, same pool: exact quote");
        assertEq(usdc.balanceOf(curator), 0);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
        assertEq(escrow.totalHeld(), AMOUNT);
        assertEq(usdc.balanceOf(address(escrow)), AMOUNT);
        _assertAllowancesZero(SWAP_ROUTER_02);
        _assertEventPaid(vm.getRecordedLogs(), WETH, got);
    }

    function test_fork_swapRouter02_minOutTooHigh_fallsBackToUsdc() public onlyFork {
        uint256 quoted = _quoteUsdcToWeth(NET);
        uint256 minOut = quoted * 2;
        // Router enforces its own min (reverts "Too little received"); escrow falls back to USDC.
        PitchEscrow.PayoutSwap memory s = PitchEscrow.PayoutSwap({
            tokenOut: WETH, minOut: minOut, routerCalldata: _swapRouter02Calldata(NET, minOut)
        });
        vm.prank(operator);
        escrow.decideWithSwap(ID, true, FEEDBACK, s);
        assertEq(usdc.balanceOf(curator), NET);
        assertEq(IERC20(WETH).balanceOf(curator), 0);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
        _assertAllowancesZero(SWAP_ROUTER_02);

        // And when the router's own min is 0 but the escrow's minOut is above what arrives, the escrow's outcome
        // check is what refuses it.
        s = PitchEscrow.PayoutSwap({tokenOut: WETH, minOut: minOut, routerCalldata: _swapRouter02Calldata(NET, 0)});
        vm.recordLogs();
        vm.prank(operator);
        escrow.decideWithSwap(ID2, true, FEEDBACK, s);
        assertEq(usdc.balanceOf(curator), 2 * uint256(NET));
        assertEq(IERC20(WETH).balanceOf(curator), 0);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool sawFail;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(escrow) && logs[i].topics[0] == PayoutSwapFailed.selector) {
                bytes memory reason = abi.decode(logs[i].data, (bytes));
                assertEq(bytes4(reason), PitchEscrow.SwapOutputTooLow.selector);
                sawFail = true;
            }
        }
        assertTrue(sawFail);
        assertEq(escrow.totalHeld(), 0);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    function test_fork_universalRouter_curatorPaidInNativeEth() public onlyFork {
        vm.prank(owner);
        escrow.setSwapRouter(UNIVERSAL_ROUTER);
        uint256 quoted = _quoteUsdcToWeth(NET);
        uint256 minOut = quoted * 99 / 100;
        PitchEscrow.PayoutSwap memory s = PitchEscrow.PayoutSwap({
            tokenOut: address(0), minOut: minOut, routerCalldata: _universalRouterCalldata(NET, minOut)
        });
        uint256 ethBefore = curator.balance;

        vm.recordLogs();
        vm.prank(operator);
        uint256 g0 = gasleft();
        escrow.decideWithSwap(ID, false, FEEDBACK, s);
        console2.log("gas decideWithSwap UniversalRouter -> native ETH", g0 - gasleft());

        uint256 got = curator.balance - ethBefore;
        console2.log("curator ETH (wei)", got);
        assertGe(got, minOut);
        assertEq(got, quoted, "same block, same pool: exact quote");
        assertEq(usdc.balanceOf(curator), 0);
        assertEq(IERC20(WETH).balanceOf(curator), 0);
        assertEq(usdc.balanceOf(feeRecipient), FEE);
        assertEq(address(escrow).balance, 0);
        assertEq(IERC20(WETH).balanceOf(UNIVERSAL_ROUTER), 0, "router kept no WETH");
        assertEq(escrow.totalHeld(), AMOUNT);
        _assertAllowancesZero(UNIVERSAL_ROUTER);
        _assertEventPaid(vm.getRecordedLogs(), address(0), got);
    }

    function test_fork_gas_decide() public onlyFork {
        vm.prank(operator);
        uint256 g0 = gasleft();
        escrow.decide(ID, true, FEEDBACK);
        console2.log("gas decide (real USDC)", g0 - gasleft());
        assertEq(usdc.balanceOf(curator), NET);
    }

    function _assertEventPaid(Vm.Log[] memory logs, address tokenOut, uint256 amountOut) internal view {
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == address(escrow) && logs[i].topics[0] == CuratorPaidInToken.selector) {
                assertEq(logs[i].topics[1], ID);
                assertEq(address(uint160(uint256(logs[i].topics[2]))), curator);
                assertEq(address(uint160(uint256(logs[i].topics[3]))), tokenOut);
                (uint96 usdcIn, uint256 out) = abi.decode(logs[i].data, (uint96, uint256));
                assertEq(usdcIn, NET);
                assertEq(out, amountOut);
                seen = true;
            }
            assertTrue(logs[i].topics[0] != PayoutSwapFailed.selector, "no fallback");
        }
        assertTrue(seen, "CuratorPaidInToken emitted");
    }
}
