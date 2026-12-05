/**
 * Uniswap Trading API client (docs/UNISWAP.md).
 *
 * Pitch402 keeps USDC as the only currency inside the escrow. Uniswap sits at
 * the edges:
 *   - funding: a buyer holding ETH gets a ready-to-send swap that delivers the
 *     exact USDC a review costs to their own wallet. They then answer the 402
 *     exactly as before. The swap does not go straight into the escrow: x402's
 *     `exact` scheme needs the payer's EIP-3009 signature, and a plain transfer
 *     would land unattributed, so refunds and ratings could not find the payer.
 *   - payout (escrow v4): the curator's share is swapped into the token they
 *     chose when the decision is paid.
 *
 * The API key stays on the server. Base Sepolia (84532) is a supported testnet
 * of the Trading API; UniswapX is not, so only CLASSIC routes come back.
 */
import { erc20Abi, formatUnits, type Address } from 'viem'
import {
  NETWORKS,
  PAY_WITH_TOKENS,
  UNISWAP,
  USDC_DECIMALS,
  type PayWithSymbol,
} from '@/config/pitch402.config'
import { readClient } from '@/lib/escrow'
import { buildFundingSwap } from '@/lib/uniswap-router'

const BASE_SEPOLIA = NETWORKS['base-sepolia']
const USDC = BASE_SEPOLIA.asset.address as Address

export class UniswapError extends Error {
  constructor(
    message: string,
    public readonly detail: string | null = null,
  ) {
    super(message)
    this.name = 'UniswapError'
  }
}

function apiKey(): string | null {
  return process.env.UNISWAP_API_KEY?.trim() || null
}

export function uniswapConfigured(): boolean {
  return apiKey() !== null
}

export function isPayWith(value: string): value is PayWithSymbol {
  return Object.prototype.hasOwnProperty.call(PAY_WITH_TOKENS, value)
}

/** Minimal slices of the Trading API response shapes this server reads. */
type TxRequest = { to: string; from?: string; data: string; value?: string; gasLimit?: string; chainId?: number }
type ClassicQuote = {
  input?: { amount?: string; maximumAmount?: string }
  output?: { amount?: string; minimumAmount?: string; recipient?: string }
  priceImpact?: number
  routeString?: string
  gasFeeUSD?: string
  quoteId?: string
}
type QuoteResponse = {
  requestId?: string
  routing?: string
  quote?: ClassicQuote
  permitData?: unknown
  swapTransaction?: TxRequest
}

async function call<T>(path: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
  const key = apiKey()
  if (!key) throw new UniswapError('UNISWAP_API_KEY is not set')
  let res: Response
  try {
    res = await fetch(`${UNISWAP.tradingApi}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'x-universal-router-version': UNISWAP.universalRouterVersion,
        // Attribution for agent traffic: Pitch402 is built for agents that buy on their own.
        'x-agent-info': JSON.stringify({ decision_origin: 'autonomous', integration_name: 'pitch402' }),
        ...headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (err) {
    throw new UniswapError(`Uniswap Trading API ${path} unreachable`, err instanceof Error ? err.message : String(err))
  }
  const text = await res.text()
  if (!res.ok) {
    let detail = text.slice(0, 300)
    try {
      const parsed = JSON.parse(text) as { errorCode?: string; detail?: string }
      detail = [parsed.errorCode, parsed.detail].filter(Boolean).join(': ') || detail
    } catch {
      // not JSON; keep the raw text
    }
    throw new UniswapError(`Uniswap Trading API ${path} answered ${res.status}`, detail)
  }
  return JSON.parse(text) as T
}

export type FundingPlan =
  | {
      needed: false
      pay_with: PayWithSymbol
      usdc_balance_atomic: string
      message: string
    }
  | {
      needed: true
      /** trading_api: Uniswap's hosted router. v3_onchain: QuoterV2 + Universal Router, built here when the API cannot route. */
      provider: 'uniswap_trading_api' | 'uniswap_v3_onchain'
      fallback_reason: string | null
      pay_with: PayWithSymbol
      chain_id: number
      usdc_balance_atomic: string
      /** USDC the swap delivers: the review price minus what the wallet already holds. */
      usdc_out_atomic: string
      amount_in: { atomic: string; formatted: string; max_atomic: string | null; symbol: string }
      slippage_percent: number
      price_impact_percent: number | null
      route: string | null
      request_id: string | null
      transaction: { to: string; data: string; value: string; chain_id: number; gas_limit: string | null }
      then: string
      note: string
    }

/**
 * A swap that puts exactly the missing USDC in `payer`'s wallet, paid with
 * `payWith`. Reads the wallet's USDC balance first, so a wallet that already
 * holds part of the price only swaps for the rest.
 */
export async function fundingPlan(input: {
  payer: Address
  amountAtomic: string
  payWith: PayWithSymbol
}): Promise<FundingPlan> {
  const token = PAY_WITH_TOKENS[input.payWith]
  const balance = await readClient().readContract({
    address: USDC,
    abi: erc20Abi,
    functionName: 'balanceOf',
    args: [input.payer],
  })
  const price = BigInt(input.amountAtomic)
  const shortfall = price > balance ? price - balance : 0n
  if (shortfall === 0n) {
    return {
      needed: false,
      pay_with: input.payWith,
      usdc_balance_atomic: balance.toString(),
      message: 'This wallet already holds enough USDC for the review. No swap needed; answer the 402 directly.',
    }
  }

  const common = {
    needed: true as const,
    pay_with: input.payWith,
    chain_id: BASE_SEPOLIA.chainId,
    usdc_balance_atomic: balance.toString(),
    usdc_out_atomic: shortfall.toString(),
    slippage_percent: UNISWAP.slippagePercent,
  }

  // The hosted router first. If it cannot route this chain, build the same
  // swap from Uniswap's onchain contracts and say so.
  let fallbackReason: string
  try {
    const api = await tradingApiFunding(input.payer, shortfall, token.address)
    return { ...common, provider: 'uniswap_trading_api', fallback_reason: null, ...api, then: THEN, note: note(price) }
  } catch (err) {
    if (!(err instanceof UniswapError)) throw err
    fallbackReason = err.detail ? `${err.message}: ${err.detail}` : err.message
  }
  const built = await buildFundingSwap(input.payer, shortfall)
  return {
    ...common,
    provider: 'uniswap_v3_onchain',
    fallback_reason: fallbackReason,
    amount_in: {
      atomic: built.amountIn.toString(),
      formatted: formatUnits(built.amountIn, token.decimals),
      max_atomic: built.maxIn.toString(),
      symbol: token.symbol,
    },
    price_impact_percent: null,
    route: built.route,
    request_id: null,
    transaction: {
      to: built.tx.to,
      data: built.tx.data,
      value: built.tx.value.toString(),
      chain_id: BASE_SEPOLIA.chainId,
      gas_limit: null,
    },
    then: THEN,
    note: note(price),
  }
}

const THEN =
  'Send this transaction from the paying wallet. Once it confirms, the wallet holds the USDC: POST to next_action.url and answer the 402 as usual.'

function note(price: bigint): string {
  return `Testnet swap. Quotes go stale within about a minute; re-quote if the swap reverts. Unspent ETH is returned. The review is still priced and escrowed in USDC (${formatUnits(price, USDC_DECIMALS)} USDC).`
}

/** EXACT_OUTPUT quote and transaction from the Uniswap Trading API. */
async function tradingApiFunding(payer: Address, shortfall: bigint, tokenIn: string) {
  const token = Object.values(PAY_WITH_TOKENS).find((t) => t.address === tokenIn)!
  const quote = await call<QuoteResponse>('/quote', {
    type: 'EXACT_OUTPUT',
    amount: shortfall.toString(),
    tokenIn,
    tokenOut: USDC,
    tokenInChainId: BASE_SEPOLIA.chainId,
    tokenOutChainId: BASE_SEPOLIA.chainId,
    swapper: payer,
    recipient: payer,
    slippageTolerance: UNISWAP.slippagePercent,
    routingPreference: 'BEST_PRICE',
    protocols: ['V2', 'V3', 'V4'],
  })

  if (quote.routing !== 'CLASSIC' || !quote.quote) {
    throw new UniswapError('Uniswap returned no onchain route for this swap', `routing: ${quote.routing ?? 'none'}`)
  }

  // Native ETH in needs no Permit2 signature, so the quote normally carries a
  // ready transaction. If not, ask /swap to build one from the quote.
  let tx = quote.swapTransaction ?? null
  if (!tx) {
    const swap = await call<{ swap?: TxRequest }>('/swap', { quote: quote.quote })
    tx = swap.swap ?? null
  }
  if (!tx?.to || !tx.data) throw new UniswapError('Uniswap returned no swap transaction')

  // The buyer agent's wallet policy allows the Universal Router and nothing
  // else. Refuse to hand out a transaction that goes anywhere else.
  if (tx.to.toLowerCase() !== UNISWAP.universalRouter.toLowerCase()) {
    throw new UniswapError('Uniswap returned a transaction to an unexpected contract', tx.to)
  }

  const amountIn = quote.quote.input?.amount ?? '0'
  return {
    amount_in: {
      atomic: amountIn,
      formatted: formatUnits(BigInt(amountIn), token.decimals),
      max_atomic: quote.quote.input?.maximumAmount ?? null,
      symbol: token.symbol,
    },
    price_impact_percent: typeof quote.quote.priceImpact === 'number' ? quote.quote.priceImpact : null,
    route: quote.quote.routeString ?? null,
    request_id: quote.requestId ?? null,
    transaction: {
      to: tx.to,
      data: tx.data,
      value: tx.value ?? '0',
      chain_id: BASE_SEPOLIA.chainId,
      gas_limit: tx.gasLimit ?? null,
    },
  }
}

