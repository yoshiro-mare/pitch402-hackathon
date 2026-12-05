/**
 * Pitch402's platform fee, read from the PitchEscrow contract rather than
 * from configuration.
 *
 * The contract is the source of truth twice over:
 *   - `feeBps()` is the rate a review gets if it opens now;
 *   - `getReview(id).feeBps` is the rate fixed onchain when that review
 *     opened. Later `setFee` calls never change it, so it is cached forever.
 *
 * A review opened on a retired contract is not on the current one (getReview
 * returns an empty record). Its rate is found by reading which contract its
 * open transaction called and taking that deployment's fee from
 * ESCROW_DEPLOYMENTS.
 *
 * If the chain cannot be read, the configured PITCH402_PLATFORM_FEE_BPS is
 * used and labeled `source: "config"`, so a caller can tell.
 */
import { formatUnits, type Hex } from 'viem'
import { ESCROW_ADDRESS, ESCROW_DEPLOYMENTS, PLATFORM_FEE_BPS, USDC_DECIMALS } from '@/config/pitch402.config'
import { ESCROW_ABI, escrowId, readClient } from '@/lib/escrow'
import type { Receipt } from '@/lib/store'

export type Fee = {
  bps: number
  /** review: fixed onchain for this review. contract: the contract's current rate. config: chain unreadable. */
  source: 'review' | 'contract' | 'config'
}

const CURRENT_TTL_MS = 60_000

type FeeCache = { current: { fee: Fee; at: number } | null; reviews: Map<string, Fee> }
const cache = ((globalThis as unknown as { __pitch402Fees?: FeeCache }).__pitch402Fees ??= {
  current: null,
  reviews: new Map(),
})

const configured = (): Fee => ({ bps: PLATFORM_FEE_BPS, source: 'config' })

/** The rate a review opened now would get. Cached for a minute. */
export async function currentFee(): Promise<Fee> {
  if (!ESCROW_ADDRESS) return configured()
  if (cache.current && Date.now() - cache.current.at < CURRENT_TTL_MS) return cache.current.fee
  try {
    const bps = await readClient().readContract({
      address: ESCROW_ADDRESS as Hex,
      abi: ESCROW_ABI,
      functionName: 'feeBps',
    })
    const fee: Fee = { bps: Number(bps), source: 'contract' }
    cache.current = { fee, at: Date.now() }
    return fee
  } catch {
    // A stale onchain value is still better than configuration.
    return cache.current?.fee ?? configured()
  }
}

/** The rate of a review opened on a retired contract, from the contract its open transaction called. */
async function retiredContractFee(openTx: Hex): Promise<Fee | null> {
  try {
    const tx = await readClient().getTransaction({ hash: openTx })
    const to = tx.to?.toLowerCase()
    const deployment = ESCROW_DEPLOYMENTS.find((d) => d.address.toLowerCase() === to)
    return deployment ? { bps: deployment.fee_bps, source: 'review' } : null
  } catch {
    return null
  }
}

/**
 * The fee for each submission, keyed by submission id. Reviews already opened
 * onchain get their own fixed rate (one multicall for the whole list, then
 * cached); the rest get the contract's current rate.
 */
export async function feesFor(receipts: Receipt[]): Promise<Map<string, Fee>> {
  const out = new Map<string, Fee>()
  const opened = receipts.filter((r) => r.escrowOpenTx?.startsWith('0x') && !cache.reviews.has(r.id))

  if (ESCROW_ADDRESS && opened.length) {
    try {
      const results = await readClient().multicall({
        allowFailure: true,
        contracts: opened.map((r) => ({
          address: ESCROW_ADDRESS as Hex,
          abi: ESCROW_ABI,
          functionName: 'getReview' as const,
          args: [escrowId(r.id)] as const,
        })),
      })
      await Promise.all(
        opened.map(async (r, i) => {
          const res = results[i]
          if (res.status !== 'success') return
          // status 0 = not on this contract: it was opened on a retired one.
          const fee =
            res.result.status !== 0
              ? ({ bps: res.result.feeBps, source: 'review' } as Fee)
              : await retiredContractFee(r.escrowOpenTx as Hex)
          if (fee) cache.reviews.set(r.id, fee)
        }),
      )
    } catch {
      // Fall through: unread reviews get the current rate below, uncached.
    }
  }

  const needCurrent = receipts.some((r) => !cache.reviews.has(r.id))
  const current = needCurrent ? await currentFee() : null
  for (const r of receipts) out.set(r.id, cache.reviews.get(r.id) ?? current!)
  return out
}

export async function feeFor(receipt: Receipt): Promise<Fee> {
  return (await feesFor([receipt])).get(receipt.id)!
}

const NOTES: Record<Fee['source'], string> = {
  review: 'Fee fixed onchain when this review opened: getReview(review_id).feeBps.',
  contract: "The escrow contract's current fee; it is fixed onchain when the review opens.",
  config: 'The escrow contract could not be read just now, so this is the configured fee.',
}

/**
 * What a decided review pays out, accept or decline: the curator's share and
 * Pitch402's fee. Same round-down math as PitchEscrow.decide. A refund returns
 * the full amount.
 */
export function payoutSplit(amountAtomic: string, fee: Fee) {
  const amount = BigInt(amountAtomic)
  const cut = (amount * BigInt(fee.bps)) / BigInt(10_000)
  const usdc = (v: bigint) => formatUnits(v, USDC_DECIMALS)
  return {
    fee_bps: fee.bps,
    fee_source: fee.source,
    curator: usdc(amount - cut),
    platform_fee: usdc(cut),
    note: `${NOTES[fee.source]} Paid out when the curator makes a valid decision, accept or decline. A cancelled or expired review refunds the artist in full, with no fee.`,
  }
}

/** "10%" style, for prose. */
export function feePercent(fee: Fee): string {
  return `${fee.bps / 100}%`
}
