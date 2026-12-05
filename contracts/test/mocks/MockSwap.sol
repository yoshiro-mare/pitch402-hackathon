// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MockUSDC} from "./MockUSDC.sol";

/// @dev 18-decimal token the curator may choose to be paid in.
contract MockToken is ERC20 {
    constructor() ERC20("Mock Out", "OUT") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @dev USDC with a backdoor so a mock router can take more than its allowance, to exercise the escrow's
///      own "spent <= curatorAmount" outcome check (a real token would stop this at the allowance).
contract LeakyUSDC is MockUSDC {
    function steal(address from, address to, uint256 amount) external {
        _transfer(from, to, amount);
    }
}

/// @dev Minimal Permit2 AllowanceTransfer: allowance per (owner, token, spender) with expiration, and
///      transferFrom that needs both the Permit2 allowance and the owner's ERC20 approval to Permit2.
contract MockPermit2 {
    struct Allowance {
        uint160 amount;
        uint48 expiration;
        uint48 nonce;
    }

    mapping(address => mapping(address => mapping(address => Allowance))) internal _allowance;

    error AllowanceExpired(uint256 deadline);
    error InsufficientAllowance(uint256 amount);

    function approve(address token, address spender, uint160 amount, uint48 expiration) external {
        Allowance storage a = _allowance[msg.sender][token][spender];
        a.amount = amount;
        a.expiration = expiration == 0 ? uint48(block.timestamp) : expiration;
    }

    function allowance(address user, address token, address spender)
        external
        view
        returns (uint160 amount, uint48 expiration, uint48 nonce)
    {
        Allowance memory a = _allowance[user][token][spender];
        return (a.amount, a.expiration, a.nonce);
    }

    function transferFrom(address from, address to, uint160 amount, address token) external {
        Allowance storage a = _allowance[from][token][msg.sender];
        if (block.timestamp > a.expiration) revert AllowanceExpired(a.expiration);
        if (a.amount < amount) revert InsufficientAllowance(a.amount);
        a.amount -= amount;
        IERC20(token).transferFrom(from, to, amount);
    }
}

/// @dev Router stand-in. `swap` pulls USDC from the caller (directly or via Permit2) and pays `tokenOut`
///      (address(0) = native ETH) to `recipient` at `rate` out-units per 1e6 USDC units. `mode` makes it misbehave.
contract MockRouter {
    enum Mode {
        Honest, //          pull amountIn, pay amountIn * rate
        PullMore, //        pull amountIn + extra through the allowance (a real token stops this)
        StealMore, //       pull amountIn, then take `extra` more through LeakyUSDC's backdoor
        PayLess, //         pull amountIn, pay half
        PayNothing, //      pull amountIn, pay nothing
        Revert, //          revert with a reason
        PullHalf, //        pull only half, leaving allowance behind; pay for what it pulled
        GasBurn, //         loop until out of gas
        RevertBomb, //      revert with 10 kB of data
        PayToEscrow //      deliver native ETH to the escrow instead of the curator
    }

    IERC20 public immutable usdc;
    MockPermit2 public immutable permit2;
    MockToken public immutable tokenOutErc20;

    Mode public mode;
    bool public usePermit2;
    uint256 public rate = 1e12; // 1 USDC (1e6) -> 1e18 out units by default
    uint256 public extra = 1;

    address public reenterTarget;
    bytes public reenterPayload;
    bool public bubbleReentry;
    bool public lastReentryOk;
    bytes public lastReentryData;

    error RouterSaysNo();

    constructor(IERC20 usdc_, MockPermit2 permit2_, MockToken tokenOut_) payable {
        usdc = usdc_;
        permit2 = permit2_;
        tokenOutErc20 = tokenOut_;
    }

    receive() external payable {}

    function configure(Mode mode_, bool usePermit2_, uint256 rate_, uint256 extra_) external {
        mode = mode_;
        usePermit2 = usePermit2_;
        rate = rate_;
        extra = extra_;
    }

    function armReentry(address target, bytes calldata payload, bool bubble) external {
        reenterTarget = target;
        reenterPayload = payload;
        bubbleReentry = bubble;
    }

    /// @dev Lets the router become a pending owner's acceptor, for the sweep reentry test.
    function exec(address target, bytes calldata data) external {
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }

    function swap(address tokenOut, uint256 amountIn, address recipient) external {
        if (reenterTarget != address(0)) {
            (bool ok, bytes memory ret) = reenterTarget.call(reenterPayload);
            lastReentryOk = ok;
            lastReentryData = ret;
            if (!ok && bubbleReentry) {
                assembly {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
        }

        Mode m = mode;
        if (m == Mode.Revert) revert RouterSaysNo();
        if (m == Mode.GasBurn) {
            uint256 i;
            while (true) {
                unchecked {
                    ++i;
                }
            }
        }
        if (m == Mode.RevertBomb) {
            assembly {
                revert(0, 10000)
            }
        }

        uint256 pull = amountIn;
        if (m == Mode.PullMore) pull = amountIn + extra;
        if (m == Mode.PullHalf) pull = amountIn / 2;
        _pull(msg.sender, pull);
        if (m == Mode.StealMore) LeakyUSDC(address(usdc)).steal(msg.sender, address(this), extra);

        uint256 out = (pull * rate) / 1e6;
        if (m == Mode.PayLess) out /= 2;
        if (m == Mode.PayNothing) out = 0;
        if (m == Mode.PayToEscrow) recipient = msg.sender;
        if (out == 0) return;

        if (tokenOut == address(0)) {
            (bool ok,) = recipient.call{value: out}("");
            require(ok, "ETH transfer failed");
        } else {
            MockToken(tokenOut).mint(recipient, out);
        }
    }

    function _pull(address from, uint256 amount) internal {
        if (amount == 0) return;
        if (usePermit2) {
            permit2.transferFrom(from, address(this), uint160(amount), address(usdc));
        } else {
            usdc.transferFrom(from, address(this), amount);
        }
    }
}

/// @dev A curator that is a contract with no way to receive ETH.
contract EthRejectingCurator {}
