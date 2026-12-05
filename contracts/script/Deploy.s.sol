// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {PitchEscrow} from "../src/PitchEscrow.sol";

/// @notice Deploys PitchEscrow to Base Sepolia ONLY.
/// @dev Env: DEPLOYER_PRIVATE_KEY, ESCROW_OWNER, ESCROW_OPERATOR. Keys are read from env, never written.
///      Optional: ESCROW_FEE_BPS (default 1000 = 10%, max 2000), ESCROW_FEE_RECIPIENT (default ESCROW_OWNER),
///      ESCROW_SWAP_ROUTER (default Uniswap Universal Router 2.1.2; 0x0 deploys with swaps disabled),
///      ESCROW_PERMIT2 (default Uniswap Permit2; 0x0 disables the Permit2 approval path).
///      forge script script/Deploy.s.sol --rpc-url base_sepolia --broadcast
contract Deploy is Script {
    uint256 internal constant BASE_SEPOLIA_CHAIN_ID = 84532;
    uint256 internal constant DEFAULT_FEE_BPS = 1000;
    /// @dev Circle USDC on Base Sepolia. Verified onchain (symbol USDC, decimals 6) — see CLAUDE.md.
    address internal constant USDC_BASE_SEPOLIA = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    /// @dev Uniswap Universal Router v2.1.2 on Base Sepolia (Uniswap/universal-router deploy-addresses/
    ///      base-sepolia.json). Code verified with `cast code` on 84532, 2026-12-05.
    address internal constant UNIVERSAL_ROUTER_BASE_SEPOLIA = 0x8702463e73f74d0b6765aBceb314Ef07aCb92650;
    /// @dev Uniswap Permit2 (same address on every chain). Code verified on 84532, 2026-12-05.
    address internal constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;

    error WrongChain(uint256 chainId);
    error UsdcCheckFailed();
    error FeeBpsOutOfRange(uint256 feeBps);
    error NoCodeAt(address account);

    function run() external returns (PitchEscrow escrow) {
        if (block.chainid != BASE_SEPOLIA_CHAIN_ID) revert WrongChain(block.chainid);
        if (USDC_BASE_SEPOLIA.code.length == 0 || IERC20Metadata(USDC_BASE_SEPOLIA).decimals() != 6) {
            revert UsdcCheckFailed();
        }

        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address owner = vm.envAddress("ESCROW_OWNER");
        address operator = vm.envAddress("ESCROW_OPERATOR");
        uint256 feeBps = vm.envOr("ESCROW_FEE_BPS", DEFAULT_FEE_BPS);
        // Checked here (not only in the constructor) so a value > uint16 max cannot silently truncate.
        if (feeBps > 2000) revert FeeBpsOutOfRange(feeBps);
        address feeRecipient = vm.envOr("ESCROW_FEE_RECIPIENT", owner);
        address swapRouter = vm.envOr("ESCROW_SWAP_ROUTER", UNIVERSAL_ROUTER_BASE_SEPOLIA);
        address permit2 = vm.envOr("ESCROW_PERMIT2", PERMIT2);
        if (swapRouter != address(0) && swapRouter.code.length == 0) revert NoCodeAt(swapRouter);
        if (permit2 != address(0) && permit2.code.length == 0) revert NoCodeAt(permit2);

        vm.startBroadcast(deployerKey);
        escrow = new PitchEscrow(
            IERC20(USDC_BASE_SEPOLIA), owner, operator, uint16(feeBps), feeRecipient, swapRouter, permit2
        );
        vm.stopBroadcast();

        console2.log("PitchEscrow", address(escrow));
        console2.log("version", escrow.VERSION());
        console2.log("owner", owner);
        console2.log("operator", operator);
        console2.log("usdc", USDC_BASE_SEPOLIA);
        console2.log("feeBps", feeBps);
        console2.log("feeRecipient", feeRecipient);
        console2.log("swapRouter", swapRouter);
        console2.log("permit2", permit2);
    }
}
