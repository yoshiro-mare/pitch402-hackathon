import {
  DEFAULT_PRICING,
  DEFAULT_TERM,
  MAX_REVIEW_PRICE_USDC,
  USDC_DECIMALS,
  type Pricing,
  type Term,
} from '@/config/pitch402.config'

/**
 * One review at one playlist's price. Since v3 the price does not depend on
 * the slot number or on how long a track would stay: paying more for a better
 * position or a longer stay would be paying for placement.
 */
export type Price = {
  currency: 'USDC'
  decimals: number
  term: Term
  /** decimal string, e.g. "2" */
  amount: string
  /** same value in USDC's smallest unit (6 decimals), decimal string */
  amountAtomic: string
}

/** Snake-case shape served to agents, so every endpoint prices identically. */
export function serializePrice(price: Price) {
  return {
    currency: price.currency,
    decimals: price.decimals,
    what: 'one review',
    amount: price.amount,
    amount_atomic: price.amountAtomic,
  }
}

/** Parse a decimal string like "2.5" into USDC's smallest unit. */
export function toAtomic(decimalAmount: string, decimals = USDC_DECIMALS): bigint {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(decimalAmount.trim())
  if (!match) throw new Error(`not a decimal amount: ${decimalAmount}`)
  const [, whole, fraction = ''] = match
  if (fraction.length > decimals) {
    throw new Error(`${decimalAmount} has more than ${decimals} decimals`)
  }
  return BigInt(whole + fraction.padEnd(decimals, '0'))
}

/** Render USDC's smallest unit back to a trimmed decimal string. */
export function fromAtomic(atomic: bigint, decimals = USDC_DECIMALS): string {
  const base = 10n ** BigInt(decimals)
  const whole = atomic / base
  const fraction = (atomic % base).toString().padStart(decimals, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : `${whole}`
}

/**
 * Price one review. This is the quote price only: the price a buyer actually
 * pays is snapshotted at payment time and never repriced afterwards.
 */
export function priceFor(pricing: Pricing = DEFAULT_PRICING): Price {
  const amountAtomic = toAtomic(pricing.reviewPrice)
  return {
    currency: 'USDC',
    decimals: USDC_DECIMALS,
    term: DEFAULT_TERM,
    amount: fromAtomic(amountAtomic),
    amountAtomic: amountAtomic.toString(),
  }
}

/** A playlist's pricing as served to agents. */
export function serializePricing(pricing: Pricing) {
  return {
    review_price: pricing.reviewPrice,
    currency: 'USDC',
    note: 'One flat price per review, set by the curator. It buys a decision with feedback, not a playlist position.',
  }
}

/** Check a review price a curator typed. Returns the normalized price or an error message. */
export function parseReviewPrice(raw: unknown): { price: string } | { error: string } {
  const price = typeof raw === 'number' ? String(raw) : raw
  if (typeof price !== 'string' || !/^\d+(\.\d{1,6})?$/.test(price.trim()) || toAtomic(price.trim()) === BigInt(0)) {
    return { error: 'review_price must be a positive USDC amount with at most 6 decimals, e.g. "2" or "1.5"' }
  }
  if (Number(price) > MAX_REVIEW_PRICE_USDC) return { error: `review_price is above ${MAX_REVIEW_PRICE_USDC} USDC` }
  return { price: fromAtomic(toAtomic(price.trim())) }
}
