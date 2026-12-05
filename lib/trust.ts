/**
 * Curator trust signals. See docs/TRUST.md.
 *
 * What an artist (or their agent) wants to know before paying a curator for a
 * review, all computed from what Pitch402 records:
 *
 *   acceptance   how often this curator says yes, out of reviews they decided
 *   response     how fast they decide, and how often they let a review expire
 *   feedback     how useful paying artists rated their feedback (v3)
 *   kept         of the tracks they accepted, how many were still on the
 *                playlist a week later (v3)
 *   money        USDC paid in, paid to the curator, and refunded to artists
 *   complaints   signed reports from paying wallets that a review was not
 *                done properly, and how the operator ruled. Enough upheld
 *                ones in COMPLAINTS.suspendWindowDays suspend selling.
 *
 * Honesty rules:
 * - Raw counts are always served. Rates appear only once the sample is big
 *   enough (TRUST_MIN_DECIDED, TRUST_MIN_RATED, TRUST_MIN_KEPT_SAMPLE).
 * - Every counted review links to its escrow transactions, and the response
 *   names the contracts and events, so anyone can recompute the money record
 *   onchain without trusting this database.
 * - Nothing here is about streams. The Spotify Web API reports none.
 */
import { formatUnits } from 'viem'
import {
  COMPLAINTS,
  ESCROW_DEPLOYMENTS,
  KEPT_AFTER_DAYS,
  NETWORKS,
  TRUST_MIN_DECIDED,
  TRUST_MIN_KEPT_SAMPLE,
  TRUST_MIN_RATED,
  USDC_DECIMALS,
} from '@/config/pitch402.config'
import { findCurator, type Curator } from '@/lib/curator'
import { keptStatus } from '@/lib/cycle'
import { escrowId, explorerTx } from '@/lib/escrow'
import { listSubmissions, playlistIdsForCurator, type Receipt } from '@/lib/store'

/** Reviews that count toward the record. legacy (v1 paid placements) never went through review. */
function counted(r: Receipt): boolean {
  return r.status !== 'legacy' && r.settled
}

/** Yes: v3 accepted, and v2 verified placements. */
const ACCEPTED = new Set<Receipt['status']>(['accepted', 'placed', 'completed'])
/** No: v3 declined (curator paid) and v2 rejected (artist refunded). */
const REJECTED = new Set<Receipt['status']>(['declined', 'rejected'])
/** Money went to the curator: every v3 decision, and v2 verified placements. */
const PAID_TO_CURATOR = new Set<Receipt['status']>(['accepted', 'declined', 'placed', 'completed'])
/** Money went back to the artist in full. */
const REFUNDED = new Set<Receipt['status']>(['rejected', 'expired', 'cancelled'])

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const round = (n: number, places = 3) => Math.round(n * 10 ** places) / 10 ** places
const usdc = (v: bigint) => formatUnits(v, USDC_DECIMALS)

export type TrustStats = ReturnType<typeof computeTrust>

/** Complaints on these submissions, and whether they add up to a suspension. Pure. */
export function complaintStats(all: Receipt[], now = Date.now()) {
  const since = now - COMPLAINTS.suspendWindowDays * 86_400_000
  let filed = 0
  let upheld = 0
  let open = 0
  let dismissed = 0
  let recent = 0
  for (const r of all) {
    const c = r.complaint
    if (!c) continue
    filed += 1
    if (c.status === 'open') open += 1
    else if (c.status === 'dismissed') dismissed += 1
    else {
      upheld += 1
      if (c.resolvedAt && Date.parse(c.resolvedAt) >= since) recent += 1
    }
  }
  return {
    filed,
    upheld,
    dismissed,
    open,
    upheld_last_90_days: recent,
    suspended: recent >= COMPLAINTS.suspendAt,
    suspend_at: COMPLAINTS.suspendAt,
    window_days: COMPLAINTS.suspendWindowDays,
    note: `Paying wallets can report a review as copy-pasted, not listened to, incoherent or abusive, within ${COMPLAINTS.windowDays} days. Pitch402 rules on each; upheld ones are refunded by Pitch402. ${COMPLAINTS.suspendAt} upheld in ${COMPLAINTS.suspendWindowDays} days pause selling.`,
  }
}

/** The record, from a curator's submissions. Pure, so it is easy to test. */
export function computeTrust(all: Receipt[], now = Date.now()) {
  const rows = all.filter(counted)
  let accepted = 0
  let rejected = 0
  let expired = 0
  let cancelled = 0
  let inProgress = 0
  let reviewed = BigInt(0)
  let paid = BigInt(0)
  let refunded = BigInt(0)
  let held = BigInt(0)
  const responseHours: number[] = []
  const ratings: number[] = []
  let kept = 0
  let removed = 0
  let watching = 0

  for (const r of rows) {
    const amount = BigInt(r.amountAtomic)
    reviewed += amount
    if (ACCEPTED.has(r.status)) accepted += 1
    else if (REJECTED.has(r.status)) rejected += 1
    else if (r.status === 'expired') expired += 1
    else if (r.status === 'cancelled') cancelled += 1
    else if (r.status === 'pending_review') inProgress += 1

    if (PAID_TO_CURATOR.has(r.status)) paid += amount
    else if (REFUNDED.has(r.status)) refunded += amount
    else if (r.status === 'pending_review') held += amount

    // Response time: payment to the curator's own decision. Expiries and
    // cancellations are not decisions and are reported separately.
    if ((ACCEPTED.has(r.status) || REJECTED.has(r.status)) && r.decidedAt) {
      const hours = (Date.parse(r.decidedAt) - Date.parse(r.addedAt)) / 3_600_000
      if (Number.isFinite(hours) && hours >= 0) responseHours.push(hours)
    }
    if (r.artistRating !== null) ratings.push(r.artistRating)
    if (r.status === 'accepted') {
      const k = keptStatus(r)
      if (k === 'kept') kept += 1
      else if (k === 'removed') removed += 1
      else if (k === 'watching') watching += 1
    }
  }

  const decided = accepted + rejected
  const established = decided >= TRUST_MIN_DECIDED
  const finished = decided + expired
  const keptSample = kept + removed
  return {
    label: established ? ('established' as const) : ('new' as const),
    counts: {
      reviews: rows.length,
      decided,
      accepted,
      rejected,
      expired_without_decision: expired,
      cancelled_by_curator: cancelled,
      in_progress: inProgress,
    },
    acceptance_rate: established ? round(accepted / decided) : null,
    response: {
      median_hours: established ? round(median(responseHours) ?? 0, 1) : null,
      decisions_timed: responseHours.length,
      expired_share: established && finished > 0 ? round(expired / finished) : null,
    },
    feedback: {
      rated: ratings.length,
      average_usefulness: ratings.length >= TRUST_MIN_RATED ? round(ratings.reduce((a, b) => a + b, 0) / ratings.length, 2) : null,
      min_rated_for_average: TRUST_MIN_RATED,
      note: 'Paying artists rate each decision’s feedback from 1 (useless) to 5 (very useful), signed by the wallet that paid.',
    },
    kept: {
      kept,
      removed_within_days: removed,
      still_watching: watching,
      kept_share: keptSample >= TRUST_MIN_KEPT_SAMPLE ? round(kept / keptSample) : null,
      after_days: KEPT_AFTER_DAYS,
      note: `Of the tracks this curator accepted, how many were still on their playlist ${KEPT_AFTER_DAYS} days later, from Pitch402's daily check of the playlist. Nobody pays for how long a track stays; this shows whether a curator keeps what they accept.`,
    },
    money: {
      currency: 'USDC',
      reviewed: usdc(reviewed),
      paid_to_curator: usdc(paid),
      /** v2 name for paid_to_curator */
      released: usdc(paid),
      refunded: usdc(refunded),
      held_in_escrow: usdc(held),
      refunds: rows.filter((r) => REFUNDED.has(r.status)).length,
      note: 'paid_to_curator is gross, before the platform fee: every v3 decision, accept or decline, plus v2 verified placements. refunded went back in full to the paying wallets.',
    },
    complaints: complaintStats(rows, now),
    min_decided_for_rates: TRUST_MIN_DECIDED,
  }
}

function labelNote(stats: TrustStats): string {
  return stats.label === 'new'
    ? `New curator: ${stats.counts.decided} decided review${stats.counts.decided === 1 ? '' : 's'}. Rates appear after ${TRUST_MIN_DECIDED}; until then, read the raw counts.`
    : `Based on ${stats.counts.decided} decided reviews.`
}

async function load(curatorId: string): Promise<{ playlistIds: string[]; submissions: Receipt[] }> {
  const playlistIds = await playlistIdsForCurator(curatorId)
  return { playlistIds, submissions: await listSubmissions(playlistIds) }
}

/**
 * The compact block served on playlist detail and quotes, so an agent sees the
 * curator's record right before paying.
 */
export async function trustSummary(base: string, curatorId: string | null) {
  if (!curatorId) {
    return {
      curator_id: null,
      label: 'unclaimed' as const,
      note: 'No curator account owns this playlist yet, so there is no record to show.',
    }
  }
  const { submissions } = await load(curatorId)
  const stats = computeTrust(submissions)
  return {
    curator_id: curatorId,
    label: stats.label,
    counts: stats.counts,
    acceptance_rate: stats.acceptance_rate,
    median_response_hours: stats.response.median_hours,
    expired_share: stats.response.expired_share,
    feedback_rated: stats.feedback.rated,
    average_feedback_usefulness: stats.feedback.average_usefulness,
    kept_share: stats.kept.kept_share,
    refunded_usdc: stats.money.refunded,
    complaints: stats.complaints,
    suspended: stats.complaints.suspended,
    note: labelNote(stats),
    profile_url: `${base}/api/v1/curators/${curatorId}`,
  }
}

/**
 * Is this curator's selling paused by upheld complaints? Unclaimed playlists
 * have no record, so they are never suspended.
 */
export async function curatorSuspended(curatorId: string | null): Promise<boolean> {
  if (!curatorId) return false
  const { submissions } = await load(curatorId)
  return complaintStats(submissions).suspended
}

/** The full public profile: stats, recent verifiable history, and how to check it onchain. */
export async function curatorProfile(base: string, idOrWallet: string) {
  const curator: Curator | null = await findCurator(idOrWallet)
  if (!curator) return null
  const { playlistIds, submissions } = await load(curator.id)
  const stats = computeTrust(submissions)
  const payoutWallets = [...new Set(submissions.filter(counted).map((r) => r.curatorWallet?.toLowerCase()).filter(Boolean))]
  const recent = submissions
    .filter(counted)
    .slice(0, 25)
    .map((r) => ({
      submission_id: r.id,
      playlist_id: r.playlistId,
      status: r.status,
      fit_rating: r.feedback?.fitRating ?? null,
      artist_rating: r.artistRating,
      amount: r.amount,
      paid_at: r.addedAt,
      decided_at: r.decidedAt,
      review_id: escrowId(r.id),
      escrow_open_tx_url: r.escrowOpenTx?.startsWith('0x') ? explorerTx(r.escrowOpenTx) : null,
      escrow_close_tx_url: r.escrowCloseTx?.startsWith('0x') ? explorerTx(r.escrowCloseTx) : null,
      submission_url: `${base}/api/v1/submissions/${r.id}`,
    }))

  return {
    curator: { id: curator.id, wallet: curator.wallet, name: curator.name, since: curator.createdAt },
    playlists: playlistIds.map((id) => ({ id, url: `${base}/api/v1/playlists/${id}` })),
    ...stats,
    note: labelNote(stats),
    recent,
    verify: {
      chain: NETWORKS['base-sepolia'].chain,
      contracts: ESCROW_DEPLOYMENTS,
      review_id: 'keccak256(utf8(submission_id))',
      events: {
        opened: 'ReviewOpened(bytes32 indexed id, address indexed artist, address indexed curator, uint96 amount, uint40 deadline)',
        paid: 'see paid_event on each contract: ReviewDecided on v3 (accept or decline, with feedbackHash), ReviewReleased on v1 and v2',
        refunded: 'see refunded_event on each contract: the meaning of reason 0 changed from rejected (v1, v2) to cancelled (v3)',
      },
      payout_wallets: payoutWallets,
      how: `Filter ReviewOpened by curator = each of payout_wallets on each contract, then match the paid and refunded events by id. Paid plus refunded plus still-open amounts equal the opened total. On v3, ReviewDecided carries accepted and the feedback hash, so the acceptance count is onchain too; each submission's decision.hash_preimage hashes to it. Response times, ratings and the kept check come from Pitch402's records, each linked to its transactions above.`,
    },
    sample_note:
      submissions.length >= 500
        ? 'Computed from the 500 most recent submissions.'
        : `Computed from all ${submissions.length} submissions on this curator's playlists.`,
    never_shown: 'Stream counts, saves or royalties. The Spotify Web API reports none for a playlist.',
  }
}
