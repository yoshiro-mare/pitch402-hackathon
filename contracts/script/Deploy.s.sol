// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {PitchEscrow} from "../src/PitchEscrow.sol";

/// @notice Deploys PitchEscrow to Base Sepolia ONLY.
/// @dev Env: DEPLOYER_PRIVATE_KEY, ESCROW_OWNER, ESCROW_OPERATOR. Keys are read from env, never written.
///      Optional: ESCROW_FEE_BPS (default 1000 = 10%, max 2000), ESCROW_FEE_RECIPIENT (default ESCROW_OWNER).
///      forge script script/Deploy.s.sol --rpc-url base_sepolia --broadcast
contract Deploy is Script {
    uint256 internal constant BASE_SEPOLIA_CHAIN_ID = 84532;
    uint256 internal constant DEFAULT_FEE_BPS = 1000;
    /// @dev Circle USDC on Base Sepolia. Verified onchain (symbol USDC, decimals 6) — see CLAUDE.md.
    address internal constant USDC_BASE_SEPOLIA = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;

    error WrongChain(uint256 chainId);
    error UsdcCheckFailed();
    error FeeBpsOutOfRange(uint256 feeBps);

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

        vm.startBroadcast(deployerKey);
        escrow = new PitchEscrow(IERC20(USDC_BASE_SEPOLIA), owner, operator, uint16(feeBps), feeRecipient);
        vm.stopBroadcast();

        console2.log("PitchEscrow", address(escrow));
        console2.log("version", escrow.VERSION());
        console2.log("owner", owner);
        console2.log("operator", operator);
        console2.log("usdc", USDC_BASE_SEPOLIA);
        console2.log("feeBps", feeBps);
        console2.log("feeRecipient", feeRecipient);
    }
}
