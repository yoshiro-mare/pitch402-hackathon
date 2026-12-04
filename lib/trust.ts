/**
 * Curator trust signals. See docs/TRUST.md.
 *
 * Three things an artist (or their agent) wants to know before paying a
 * curator for a review, all computed from what Pitch402 already records:
 *
 *   acceptance   how often this curator says yes, out of reviews they decided
 *   response     how fast they decide, and how often they let a review expire
 *   money        USDC reviewed, released to them, and refunded to artists
 *
 * Honesty rules:
 * - Raw counts are always served. Rates and medians appear only after
 *   TRUST_MIN_DECIDED decided reviews; before that the curator is "new".
 * - Every counted review links to its escrow transactions, and the response
 *   names the contracts and events, so anyone can recompute the money record
 *   onchain without trusting this database.
 * - Nothing here is about streams. The Spotify Web API reports none.
 */
import { formatUnits } from 'viem'
import { ESCROW_DEPLOYMENTS, NETWORKS, TRUST_MIN_DECIDED, USDC_DECIMALS } from '@/config/pitch402.config'
import { findCurator, type Curator } from '@/lib/curator'
import { escrowId, explorerTx } from '@/lib/escrow'
import { listSubmissions, playlistIdsForCurator, type Receipt } from '@/lib/store'

/** Statuses that count toward the record. legacy (v1 paid placements) never went through review. */
function counted(r: Receipt): boolean {
  return r.status !== 'legacy' && r.settled
}

const ACCEPTED = new Set<Receipt['status']>(['placed', 'completed'])
const IN_PROGRESS = new Set<Receipt['status']>(['pending_review', 'accepted'])

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

const round = (n: number, places = 3) => Math.round(n * 10 ** places) / 10 ** places
const usdc = (v: bigint) => formatUnits(v, USDC_DECIMALS)

export type TrustStats = ReturnType<typeof computeTrust>

/** The record, from a curator's submissions. Pure, so it is easy to test. */
export function computeTrust(all: Receipt[]) {
  const rows = all.filter(counted)
  let accepted = 0
  let rejected = 0
  let expired = 0
  let inProgress = 0
  let reviewed = BigInt(0)
  let released = BigInt(0)
  let refunded = BigInt(0)
  let held = BigInt(0)
  const responseHours: number[] = []

  for (const r of rows) {
    const amount = BigInt(r.amountAtomic)
    reviewed += amount
    if (ACCEPTED.has(r.status)) {
      accepted += 1
      released += amount
    } else if (r.status === 'rejected') {
      rejected += 1
      refunded += amount
    } else if (r.status === 'expired') {
      expired += 1
      refunded += amount
    } else if (IN_PROGRESS.has(r.status)) {
      inProgress += 1
      held += amount
    }
    // Response time: payment to the curator's own decision. Expiries are not
    // a decision and are reported as their own share instead.
    if ((ACCEPTED.has(r.status) || r.status === 'rejected') && r.decidedAt) {
      const hours = (Date.parse(r.decidedAt) - Date.parse(r.addedAt)) / 3_600_000
      if (Number.isFinite(hours) && hours >= 0) responseHours.push(hours)
    }
  }

  const decided = accepted + rejected
  const established = decided >= TRUST_MIN_DECIDED
  const finished = decided + expired
  return {
    label: established ? ('established' as const) : ('new' as const),
    counts: {
      reviews: rows.length,
      decided,
      accepted,
      rejected,
      expired_without_decision: expired,
      in_progress: inProgress,
    },
    acceptance_rate: established ? round(accepted / decided) : null,
    response: {
      median_hours: established ? round(median(responseHours) ?? 0, 1) : null,
      decisions_timed: responseHours.length,
      expired_share: established && finished > 0 ? round(expired / finished) : null,
    },
    money: {
      currency: 'USDC',
      reviewed: usdc(reviewed),
      released: usdc(released),
      refunded: usdc(refunded),
      held_in_escrow: usdc(held),
      refunds: rejected + expired,
      note: 'released is the gross amount paid out of escrow for accepted, verified placements, before the platform fee. refunded went back in full to the paying wallets.',
    },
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
    refunded_usdc: stats.money.refunded,
    note: labelNote(stats),
    profile_url: `${base}/api/v1/curators/${curatorId}`,
  }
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
        released: 'ReviewReleased: see released_event on each contract (v1 had no fee field)',
        refunded: 'ReviewRefunded(bytes32 indexed id, address indexed artist, uint96 amount, uint8 reason)  // reason 0 = rejected, 1 = expired',
      },
      payout_wallets: payoutWallets,
      how: `Filter ReviewOpened by curator = each of payout_wallets on each contract, then match ReviewReleased and ReviewRefunded by id. Released plus refunded plus still-open amounts equal the opened total. Response times and acceptance are computed from Pitch402's records; every one links to its transactions above.`,
    },
    sample_note:
      submissions.length >= 500
        ? 'Computed from the 500 most recent submissions.'
        : `Computed from all ${submissions.length} submissions on this curator's playlists.`,
    never_shown: 'Stream counts, saves or royalties. The Spotify Web API reports none for a playlist.',
  }
}
