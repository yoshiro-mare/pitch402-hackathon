import {
  DEFAULT_PRICING,
  DEFAULT_TERM,
  MAX_TERM_MULTIPLIER,
  MAX_TIER_PRICE_USDC,
  USDC_DECIMALS,
  type Pricing,
  type Term,
  type Tier,
  type TierId,
} from '@/config/pitch402.config'

export type Price = {
  currency: 'USDC'
  decimals: number
  /** tier base price in whole USDC, decimal string */
  base: string
  term: Term
  multiplier: number
  /** base * multiplier, decimal string, e.g. "30" */
  amount: string
  /** same value in USDC's smallest unit (6 decimals), decimal string */
  amountAtomic: string
}

/** Snake-case shape served to agents, so every endpoint prices identically. */
export function serializePrice(price: Price) {
  return {
    currency: price.currency,
    decimals: price.decimals,
    tier_base: price.base,
    term: price.term,
    multiplier: price.multiplier,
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
 * Price a spot. This is the quote price only — the price a buyer actually pays
 * is snapshotted at payment time and never repriced afterwards.
 */
export function priceFor(spot: number, term: Term = DEFAULT_TERM, pricing: Pricing = DEFAULT_PRICING): Price {
  const tier = tierForSpot(pricing, spot)
  const multiplier = pricing.termMultipliers[term]
  const amountAtomic = toAtomic(tier.price) * BigInt(multiplier)
  return {
    currency: 'USDC',
    decimals: USDC_DECIMALS,
    base: tier.price,
    term,
    multiplier,
    amount: fromAtomic(amountAtomic),
    amountAtomic: amountAtomic.toString(),
  }
}

/** The tier a spot falls in, under one playlist's pricing. */
export function tierForSpot(pricing: Pricing, spot: number): Tier {
  const tier = pricing.tiers.find((t) => spot >= t.from && spot <= t.to)
  if (!tier) throw new Error(`no tier configured for spot ${spot}`)
  return tier
}

export function tierIn(pricing: Pricing, id: TierId): Tier | null {
  return pricing.tiers.find((t) => t.id === id) ?? null
}

/** Tier ladder and term multipliers as served to agents. */
export function serializePricing(pricing: Pricing) {
  return {
    tiers: pricing.tiers.map((t) => ({ id: t.id, label: t.label, from: t.from, to: t.to, price: t.price, currency: 'USDC' })),
    termMultipliers: pricing.termMultipliers,
  }
}

/**
 * Apply a curator's price edit on top of the current pricing. Only tier prices
 * and term multipliers can change; bands stay fixed. Returns an error message
 * instead of throwing, so the route can answer 400 with it.
 */
export function applyPricingEdit(
  current: Pricing,
  edit: { tiers?: unknown; term_multipliers?: unknown },
): { pricing: Pricing } | { error: string } {
  let tiers = current.tiers
  if (edit.tiers !== undefined) {
    if (typeof edit.tiers !== 'object' || edit.tiers === null || Array.isArray(edit.tiers)) {
      return { error: 'tiers must be an object of tier id to price, e.g. {"top":"25","shelf":"2"}' }
    }
    const prices = edit.tiers as Record<string, unknown>
    for (const id of Object.keys(prices)) {
      if (!current.tiers.some((t) => t.id === id)) return { error: `unknown tier "${id}"` }
    }
    const updated: Tier[] = []
    for (const t of current.tiers) {
      const raw = prices[t.id]
      if (raw === undefined) {
        updated.push(t)
        continue
      }
      const price = typeof raw === 'number' ? String(raw) : raw
      if (typeof price !== 'string' || !/^\d+(\.\d{1,6})?$/.test(price) || toAtomic(price) === 0n) {
        return { error: `price for "${t.id}" must be a positive USDC amount with at most 6 decimals` }
      }
      if (Number(price) > MAX_TIER_PRICE_USDC) return { error: `price for "${t.id}" is above ${MAX_TIER_PRICE_USDC} USDC` }
      updated.push({ ...t, price })
    }
    tiers = updated
  }

  let termMultipliers = current.termMultipliers
  if (edit.term_multipliers !== undefined) {
    if (typeof edit.term_multipliers !== 'object' || edit.term_multipliers === null) {
      return { error: 'term_multipliers must be an object like {"3m":3,"1y":10}' }
    }
    const next = { ...current.termMultipliers }
    for (const [term, value] of Object.entries(edit.term_multipliers as Record<string, unknown>)) {
      if (!(term in next)) return { error: `unknown term "${term}"` }
      if (term === 'cycle' && value !== 1) return { error: 'the cycle multiplier is always 1' }
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_TERM_MULTIPLIER) {
        return { error: `multiplier for "${term}" must be a whole number from 1 to ${MAX_TERM_MULTIPLIER}` }
      }
      next[term as Term] = value
    }
    termMultipliers = next
  }
  return { pricing: { tiers, termMultipliers } }
}
