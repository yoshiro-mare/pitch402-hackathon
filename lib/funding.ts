/**
 * Checking an artist's "pay with ETH" swap before the receipt shows it.
 *
 * The swap and the x402 payment are two transactions: the swap puts USDC in
 * the payer's own wallet, then the payer signs the usual USDC payment
 * (docs/UNISWAP.md). The server never sees the swap on its own, so the client
 * reports its hash afterwards and this module checks it onchain. A receipt only
 * says "paid with ETH" when the chain agrees:
 *
 *   - the transaction succeeded on Base Sepolia,
 *   - the Uniswap Universal Router took ETH in it (it wrapped ETH: WETH
 *     Deposit to the router),
 *   - and it delivered at least the review price in USDC to the wallet that
 *     paid for this review,
 *   - shortly before the payment.
 *
 * The check is on what happened, not on who sent the transaction: smart
 * accounts (MetaMask's EIP-7702 account, through its DelegationManager) have
 * a relayer send it, so `from` and `to` are not the artist's wallet or the
 * router even when the swap is theirs. Found in the first live ETH payment
 * from the pitch form, 2026-12-05.
 *
 * The ETH spent is what the router wrapped minus what it unwrapped back
 * (WETH Deposit − Withdrawal), so the unspent slippage margin is not counted.
 */
import { decodeEventLog, erc20Abi, getAddress, parseAbi, type Hex } from 'viem'
import { NETWORKS, UNISWAP } from '@/config/pitch402.config'
import { readClient } from '@/lib/escrow'
import type { Funding } from '@/lib/store'

const WETH = '0x4200000000000000000000000000000000000006'
const wethAbi = parseAbi(['event Deposit(address indexed dst, uint256 wad)', 'event Withdrawal(address indexed src, uint256 wad)'])

/** How far before the payment a swap may be, and how far after (clock skew). */
const BEFORE_MS = 30 * 60_000
const AFTER_MS = 5 * 60_000

export class FundingError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message)
  }
}

export async function verifyFundingSwap(input: { tx: Hex; payer: string; priceAtomic: string; paidAt: string }): Promise<Funding> {
  const client = readClient()
  const usdcAddress = NETWORKS['base-sepolia'].asset?.address
  if (!usdcAddress) throw new FundingError('usdc_unknown', 'Base Sepolia USDC is not configured.')
  const usdc = getAddress(usdcAddress)
  const payer = getAddress(input.payer)

  const [tx, receipt] = await Promise.all([
    client.getTransaction({ hash: input.tx }).catch(() => null),
    client.getTransactionReceipt({ hash: input.tx }).catch(() => null),
  ])
  if (!tx || !receipt) throw new FundingError('swap_not_found', 'No such transaction on Base Sepolia (yet). Wait for it to confirm.')
  if (receipt.status !== 'success') throw new FundingError('swap_failed', 'That transaction reverted.')
  const router = getAddress(UNISWAP.universalRouter)

  let usdcOut = 0n
  let wrapped = 0n
  let unwrapped = 0n
  for (const log of receipt.logs) {
    const address = getAddress(log.address)
    try {
      if (address === usdc) {
        const ev = decodeEventLog({ abi: erc20Abi, data: log.data, topics: log.topics })
        if (ev.eventName === 'Transfer' && getAddress(ev.args.to) === payer) usdcOut += ev.args.value
      } else if (address === getAddress(WETH)) {
        const ev = decodeEventLog({ abi: wethAbi, data: log.data, topics: log.topics })
        if (ev.eventName === 'Deposit' && getAddress(ev.args.dst) === router) wrapped += ev.args.wad
        if (ev.eventName === 'Withdrawal' && getAddress(ev.args.src) === router) unwrapped += ev.args.wad
      }
    } catch {
      // Another event from the same contract (Approval, …): not ours to count.
    }
  }
  if (wrapped === 0n) throw new FundingError('swap_not_uniswap', 'No ETH went into the Uniswap Universal Router in that transaction.')
  if (usdcOut < BigInt(input.priceAtomic)) {
    throw new FundingError('swap_too_small', `The swap delivered ${usdcOut} atomic USDC to the payer, less than the price ${input.priceAtomic}.`)
  }

  const block = await client.getBlock({ blockNumber: receipt.blockNumber })
  const swappedAt = new Date(Number(block.timestamp) * 1000)
  const paidAt = Date.parse(input.paidAt)
  if (swappedAt.getTime() < paidAt - BEFORE_MS || swappedAt.getTime() > paidAt + AFTER_MS) {
    throw new FundingError('swap_not_for_this_payment', 'The swap was not made within 30 minutes before this payment.')
  }

  const amountIn = wrapped - unwrapped
  return { token: 'ETH', tx: input.tx, amountIn: amountIn.toString(), usdcOut: usdcOut.toString(), swappedAt: swappedAt.toISOString() }
}
