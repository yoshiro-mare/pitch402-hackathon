/**
 * Platform-wide numbers for the landing page and agents: GET /api/v1/stats.
 *
 * v3 reviews only (paid on or after ESCROW_V3_FROM): earlier contracts paid
 * curators for placements, and mixing them in would blur "paid either way".
 * Every number is a count or a sum of recorded submissions, each of which links
 * to its escrow transactions; nothing is estimated and nothing is about streams.
 */
import { formatUnits } from 'viem'
import { ESCROW_DEPLOYMENTS, ESCROW_V3_ADDRESS, ESCROW_V3_FROM, ESCROW_V4_ADDRESS, USDC_DECIMALS } from '@/config/pitch402.config'
import { explorerAddress } from '@/lib/escrow'
import { listPlaylists, listSubmissions, type Receipt } from '@/lib/store'
import { complaintStats } from '@/lib/trust'

const usdc = (v: bigint) => formatUnits(v, USDC_DECIMALS)
const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** Statuses only v3 produces. Every v2 review is closed, so an open one is v3 too. */
const V3_ONLY = new Set<Receipt['status']>(['pending_review', 'accepted', 'declined', 'cancelled'])

/**
 * Is this a v3 review whose payment settled? Pure. `expired` existed on v2 as
 * well, so for it the payment date decides.
 */
export function isV3(r: Receipt): boolean {
  if (!r.settled) return false
  if (V3_ONLY.has(r.status)) return true
  return r.status === 'expired' && r.addedAt.slice(0, 10) >= ESCROW_V3_FROM
}

/** The numbers, from submissions. Pure, so it is easy to test. */
export function computeStats(all: Receipt[], now = Date.now()) {
  const rows = all.filter(isV3)
  const feeBps = BigInt(ESCROW_DEPLOYMENTS.find((d) => d.version === 3)?.fee_bps ?? 1000)
  const count = { accepted: 0, declined: 0, cancelled: 0, expired: 0, in_progress: 0 }
  let gross = BigInt(0)
  let fees = BigInt(0)
  let refunded = BigInt(0)
  let held = BigInt(0)
  const hours: number[] = []
  const ratings: number[] = []
  for (const r of rows) {
    const amount = BigInt(r.amountAtomic)
    if (r.status === 'accepted' || r.status === 'declined') {
      count[r.status] += 1
      gross += amount
      fees += (amount * feeBps) / BigInt(10_000)
      if (r.decidedAt) {
        const h = (Date.parse(r.decidedAt) - Date.parse(r.addedAt)) / 3_600_000
        if (Number.isFinite(h) && h >= 0) hours.push(h)
      }
    } else if (r.status === 'cancelled' || r.status === 'expired') {
      count[r.status] += 1
      refunded += amount
    } else {
      count.in_progress += 1
      held += amount
    }
    if (r.artistRating !== null) ratings.push(r.artistRating)
  }
  // Upheld complaints were refunded by Pitch402 from its fees, on top of the escrow refunds.
  let complaintRefunds = BigInt(0)
  for (const r of rows) if (r.complaint?.status === 'upheld') complaintRefunds += BigInt(r.amountAtomic)
  const c = complaintStats(rows, now)
  const m = median(hours)
  return {
    as_of: new Date(now).toISOString(),
    network: 'base-sepolia' as const,
    // v4 decides with the same rules as v3 (plus optional Uniswap payouts), so both count.
    contract: ESCROW_V4_ADDRESS,
    contract_url: explorerAddress(ESCROW_V4_ADDRESS),
    earlier_contracts: [ESCROW_V3_ADDRESS],
    since: ESCROW_V3_FROM,
    reviews: {
      paid: rows.length,
      decided: count.accepted + count.declined,
      accepted: count.accepted,
      declined: count.declined,
      cancelled: count.cancelled,
      expired: count.expired,
      in_progress: count.in_progress,
    },
    usdc: {
      paid_to_curators: usdc(gross - fees),
      platform_fees: usdc(fees),
      refunded_to_artists: usdc(refunded + complaintRefunds),
      refunded_by_escrow: usdc(refunded),
      refunded_for_complaints: usdc(complaintRefunds),
      held_in_escrow: usdc(held),
      curator_share: Number(BigInt(10_000) - feeBps) / 10_000,
    },
    median_response_hours: m === null ? null : round(m, 1),
    /** the same median in whole minutes, for decisions that come back in under an hour */
    median_response_minutes: m === null ? null : Math.round(m * 60),
    feedback: {
      rated: ratings.length,
      average_usefulness: ratings.length > 0 ? round(ratings.reduce((a, b) => a + b, 0) / ratings.length, 2) : null,
    },
    complaints: { filed: c.filed, upheld: c.upheld, open: c.open },
    note: 'Testnet (Base Sepolia) USDC. Counts every v3 review whose payment settled. paid_to_curators is after the 10% platform fee; refunds are in full. Each submission links to its escrow transactions, so any number here can be rechecked onchain. No stream counts: Spotify does not report them.',
  }
}

export async function platformStats() {
  const playlists = await listPlaylists()
  return computeStats(await listSubmissions(playlists.map((p) => p.id)))
}
