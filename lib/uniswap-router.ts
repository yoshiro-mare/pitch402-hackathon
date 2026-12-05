/**
 * Uniswap routing built by this server, for when the Trading API cannot route
 * Base Sepolia (docs/UNISWAP.md, FEEDBACK.md: on 2026-12-05 every Base Sepolia
 * quote answered UpstreamTimeoutError while Sepolia and Unichain Sepolia
 * worked with the same key).
 *
 * Same contracts the Trading API would use: QuoterV2 for the price, Universal
 * Router 2.1.2 for the swap, through the Uniswap v3 USDC/WETH 0.3% pool, the
 * one pool on Base Sepolia with real depth (about 21,000 USDC on 2026-12-05).
 * The encoding matches contracts/test/PitchEscrow.fork.t.sol, which runs it
 * against the live chain.
 */
import { encodeAbiParameters, encodeFunctionData, encodePacked, parseAbi, type Address, type Hex } from 'viem'
import { NETWORKS, UNISWAP } from '@/config/pitch402.config'
import { readClient } from '@/lib/escrow'

export const BASE_SEPOLIA_V3 = {
  quoterV2: '0xC5290058841028F1614F3A6F0F5816cAd0df5E27' as Address,
  weth: '0x4200000000000000000000000000000000000006' as Address,
  /** USDC/WETH 0.3% pool 0x46880b404CD35c165EDdefF7421019F8dD25F4Ad */
  fee: 3000,
} as const

const USDC = NETWORKS['base-sepolia'].asset.address as Address

/** Universal Router command bytes (Commands.sol). */
const CMD = { V3_SWAP_EXACT_IN: 0x00, V3_SWAP_EXACT_OUT: 0x01, WRAP_ETH: 0x0b, UNWRAP_WETH: 0x0c } as const
/** Universal Router recipient constants (Constants.sol). */
const MSG_SENDER = '0x0000000000000000000000000000000000000001' as Address
const ADDRESS_THIS = '0x0000000000000000000000000000000000000002' as Address

const quoterAbi = parseAbi([
  'function quoteExactOutputSingle((address tokenIn, address tokenOut, uint256 amount, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountIn, uint160, uint32, uint256 gasEstimate)',
  'function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160, uint32, uint256 gasEstimate)',
])
const routerAbi = parseAbi(['function execute(bytes commands, bytes[] inputs, uint256 deadline) payable'])

/** V3_SWAP_EXACT_* input on Universal Router 2.1.x: the trailing uint256[] is minHopPriceX36 (empty = off). */
const v3SwapParams = [
  { type: 'address' },
  { type: 'uint256' },
  { type: 'uint256' },
  { type: 'bytes' },
  { type: 'bool' },
  { type: 'uint256[]' },
] as const

function withSlippage(amount: bigint, up: boolean): bigint {
  const bps = BigInt(Math.round(UNISWAP.slippagePercent * 100))
  return up ? (amount * (10_000n + bps) + 9_999n) / 10_000n : (amount * (10_000n - bps)) / 10_000n
}

function deadline(seconds = 1800): bigint {
  return BigInt(Math.floor(Date.now() / 1000) + seconds)
}

/** ETH in, exactly `usdcOut` USDC to `recipient`; unspent ETH comes back. */
export async function buildFundingSwap(recipient: Address, usdcOut: bigint) {
  const { result } = await readClient().simulateContract({
    address: BASE_SEPOLIA_V3.quoterV2,
    abi: quoterAbi,
    functionName: 'quoteExactOutputSingle',
    args: [{ tokenIn: BASE_SEPOLIA_V3.weth, tokenOut: USDC, amount: usdcOut, fee: BASE_SEPOLIA_V3.fee, sqrtPriceLimitX96: 0n }],
  })
  const amountIn = result[0]
  const maxIn = withSlippage(amountIn, true)
  // Exact-output paths are written output first.
  const path = encodePacked(['address', 'uint24', 'address'], [USDC, BASE_SEPOLIA_V3.fee, BASE_SEPOLIA_V3.weth])
  const commands = encodePacked(['uint8', 'uint8', 'uint8'], [CMD.WRAP_ETH, CMD.V3_SWAP_EXACT_OUT, CMD.UNWRAP_WETH])
  const inputs: Hex[] = [
    // Wrap the ETH sent with the call; the router holds the WETH.
    encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [ADDRESS_THIS, maxIn]),
    // Pay from the router's own WETH (payerIsUser = false), USDC straight to the recipient.
    encodeAbiParameters(v3SwapParams, [recipient, usdcOut, maxIn, path, false, []]),
    // Unwrap whatever WETH is left and return it to the sender as ETH.
    encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [MSG_SENDER, 0n]),
  ]
  return {
    amountIn,
    maxIn,
    route: `[v3] 100.00% = [0.3%] USDC/WETH (QuoterV2 + Universal Router ${UNISWAP.universalRouterVersion}, built by Pitch402)`,
    tx: {
      to: UNISWAP.universalRouter as Address,
      data: encodeFunctionData({ abi: routerAbi, functionName: 'execute', args: [commands, inputs, deadline()] }),
      value: maxIn,
    },
  }
}

/**
 * Curator payout (escrow v4 `decideWithSwap`): exactly `usdcIn` USDC from the
 * escrow into `tokenOut` for the curator. The escrow is the payer through its
 * just-in-time Permit2 allowance (payerIsUser = true). Native ETH goes through
 * the router and is unwrapped to the curator.
 */
export async function buildPayoutSwap(curator: Address, usdcIn: bigint, tokenOut: 'ETH' | 'WETH') {
  const { result } = await readClient().simulateContract({
    address: BASE_SEPOLIA_V3.quoterV2,
    abi: quoterAbi,
    functionName: 'quoteExactInputSingle',
    args: [{ tokenIn: USDC, tokenOut: BASE_SEPOLIA_V3.weth, amountIn: usdcIn, fee: BASE_SEPOLIA_V3.fee, sqrtPriceLimitX96: 0n }],
  })
  const expectedOut = result[0]
  const minOut = withSlippage(expectedOut, false)
  const path = encodePacked(['address', 'uint24', 'address'], [USDC, BASE_SEPOLIA_V3.fee, BASE_SEPOLIA_V3.weth])
  const native = tokenOut === 'ETH'
  const commands = native
    ? encodePacked(['uint8', 'uint8'], [CMD.V3_SWAP_EXACT_IN, CMD.UNWRAP_WETH])
    : encodePacked(['uint8'], [CMD.V3_SWAP_EXACT_IN])
  const inputs: Hex[] = [encodeAbiParameters(v3SwapParams, [native ? ADDRESS_THIS : curator, usdcIn, minOut, path, true, []])]
  if (native) inputs.push(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [curator, minOut]))
  return {
    tokenOut: native ? ('0x0000000000000000000000000000000000000000' as Address) : BASE_SEPOLIA_V3.weth,
    expectedOut,
    minOut,
    routerCalldata: encodeFunctionData({ abi: routerAbi, functionName: 'execute', args: [commands, inputs, deadline()] }),
  }
}
