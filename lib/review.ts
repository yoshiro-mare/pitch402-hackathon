/**
 * The paid-review lifecycle. See docs/ESCROW.md.
 *
 *   pay ──> pending_review ──accept──> accepted ──verify──> placed      (escrow released to the curator)
 *                │                        │
 *                └──reject / deadline─────┴──────────────> rejected | expired  (escrow refunded to the artist)
 *
 * Two rules shape everything here:
 *
 * 1. The curator is only paid for a placement we have seen. Release happens
 *    after reading the curator's playlist and finding the track on it, never on
 *    our own record of having added it.
 * 2. The artist's refund never depends on this file. After the deadline anyone
 *    can call refund() on the contract. The server does it too, so nobody has to.
 */
import { formatUnits, type Address } from 'viem'
import {
  DEFAULT_CURATOR_WALLET,
  ESCROW_ADDRESS,
  PLATFORM_FEE_BPS,
  USDC_DECIMALS,
  REVIEW_WINDOW_HOURS,
  REVIEW_WINDOW_OVERRIDE_MINUTES,
  networkFor,
} from '@/config/pitch402.config'
import {
  EscrowError,
  escrowEnabled,
  escrowId,
  explorerTx,
  getReview,
  openReview,
  refundReview,
  rejectReview,
  releaseReview,
} from '@/lib/escrow'
import { checkTerm, serializeTerm, termCycles } from '@/lib/cycle'
import { placeTrack, serializePlacement, unplaceTrack } from '@/lib/placement'
import { SpotifyError, getConnection, playlistHasTrack, serializeTrack, type SpotifyTrack } from '@/lib/spotify'
import {
  getPlaylist,
  getReceipt,
  listUnfinished,
  updateSubmission,
  type Playlist,
  type Receipt,
  type SubmissionPatch,
} from '@/lib/store'

export function reviewDeadline(from: Date = new Date()): string {
  const ms = REVIEW_WINDOW_OVERRIDE_MINUTES ? REVIEW_WINDOW_OVERRIDE_MINUTES * 60_000 : REVIEW_WINDOW_HOURS * 3600_000
  return new Date(from.getTime() + ms).toISOString()
}

export function curatorWalletFor(playlist: Playlist): string | null {
  return playlist.curatorWallet ?? DEFAULT_CURATOR_WALLET
}

function isPastDeadline(receipt: Receipt, now = Date.now()): boolean {
  return receipt.deadline !== null && now > Date.parse(receipt.deadline)
}

function describe(err: unknown): string {
  if (err instanceof EscrowError || err instanceof SpotifyError) {
    return err.detail ? `${err.message}: ${err.detail}` : err.message
  }
  return err instanceof Error ? err.message : String(err)
}

/** Apply a patch to the stored submission and to the object in hand. */
async function update(receipt: Receipt, patch: SubmissionPatch): Promise<void> {
  await updateSubmission(receipt.playlistId, receipt.id, patch)
  Object.assign(receipt, patch)
}

export class ReviewError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly extra: Record<string, unknown> = {},
  ) {
    super(message)
    this.name = 'ReviewError'
  }
}

// --- escrow open -------------------------------------------------------------

/**
 * Allocate a settled payment to its review onchain.
 *
 * Called from the x402 settlement hook, and again by reconcile() for any
 * payment whose open did not happen. The escrow id is derived from the
 * submission id, so a second attempt reverts with ReviewExists instead of
 * double-allocating, and that case is read back and recorded as opened.
 */
export async function openEscrow(receipt: Receipt): Promise<void> {
  if (receipt.escrowOpenTx || !escrowEnabled()) return
  const curator = receipt.curatorWallet
  if (!receipt.payer || !curator || !receipt.deadline) {
    await update(receipt, {
      statusReason: `escrow not opened: missing ${!receipt.payer ? 'payer' : !curator ? 'curator wallet' : 'deadline'}`,
    })
    return
  }
  if (isPastDeadline(receipt)) {
    // The contract refuses a deadline in the past. The money is sitting in the
    // contract unallocated; the owner sweeps it and refunds the artist by hand.
    await update(receipt, {
      status: 'expired',
      decidedAt: new Date().toISOString(),
      statusReason: 'escrow was never opened before the deadline; refund handled manually from unallocated funds',
    })
    return
  }
  try {
    const hash = await openReview({
      submissionId: receipt.id,
      artist: receipt.payer as Address,
      curator: curator as Address,
      amountAtomic: receipt.amountAtomic,
      deadline: new Date(receipt.deadline),
    })
    await update(receipt, { escrowOpenTx: hash, statusReason: null })
  } catch (err) {
    // ReviewExists: an earlier attempt landed but we lost track of it.
    const onchain = await getReview(receipt.id).catch(() => null)
    if (onchain && onchain.status !== 'none') {
      await update(receipt, { escrowOpenTx: 'opened (transaction not recorded)', statusReason: null })
      return
    }
    await update(receipt, { statusReason: `escrow open failed, will retry: ${describe(err)}` })
  }
}

// --- curator decisions -------------------------------------------------------

function requireStatus(receipt: Receipt, allowed: Receipt['status'][]): void {
  if (!allowed.includes(receipt.status)) {
    throw new ReviewError(409, 'invalid_status', `submission is ${receipt.status}`, { status: receipt.status, allowed })
  }
}

function requireOpenEscrow(receipt: Receipt): void {
  if (escrowEnabled() && !receipt.escrowOpenTx) {
    throw new ReviewError(409, 'escrow_not_open', 'The payment has not been allocated to this review onchain yet.', {
      hint: 'Retry shortly. Stranded payments are re-opened by POST /api/v1/cron/reviews.',
      status_reason: receipt.statusReason,
    })
  }
}

/**
 * The curator says yes. Pitch402 adds the track to their playlist through their
 * Spotify connection, then verifies it, which releases the escrow.
 */
export async function acceptSubmission(playlist: Playlist, receipt: Receipt) {
  requireStatus(receipt, ['pending_review', 'accepted'])
  if (isPastDeadline(receipt)) {
    await expireSubmission(playlist, receipt)
    throw new ReviewError(409, 'deadline_passed', 'The review window closed; the artist was refunded.')
  }
  requireOpenEscrow(receipt)
  if (receipt.status === 'pending_review') {
    await update(receipt, { status: 'accepted', decidedAt: new Date().toISOString() })
  }
  if (receipt.placement.status !== 'placed') await placeTrack(playlist, receipt)
  return verifySubmission(playlist, receipt)
}

/** The curator says no. The artist is refunded onchain immediately. */
export async function rejectSubmission(playlist: Playlist, receipt: Receipt, reason: string | null) {
  requireStatus(receipt, ['pending_review', 'accepted'])
  requireOpenEscrow(receipt)
  let hash: string | null = null
  if (escrowEnabled()) {
    try {
      hash = await rejectReview(receipt.id)
    } catch (err) {
      throw new ReviewError(502, 'escrow_refund_failed', 'Could not refund the artist onchain. Nothing changed.', {
        detail: describe(err),
      })
    }
  }
  if (receipt.placement.status === 'placed') await unplaceTrack(playlist, receipt.trackUri)
  await update(receipt, {
    status: 'rejected',
    escrowCloseTx: hash,
    decidedAt: new Date().toISOString(),
    statusReason: reason ? `rejected by curator: ${reason}` : 'rejected by curator',
  })
  return { verified: false }
}

/**
 * Release the escrow if the track is on the curator's playlist. Anyone may ask:
 * the answer comes from Spotify, not from the caller. A curator who added the
 * track by hand without pressing accept is treated as having accepted.
 */
export async function verifySubmission(playlist: Playlist, receipt: Receipt) {
  if (receipt.status === 'placed') {
    // Already paid out. A verify now is a term check: is the track still there?
    try {
      return { verified: true, term_check: await checkTerm(playlist, receipt) }
    } catch (err) {
      throw new ReviewError(502, 'spotify_unavailable', 'Could not read the playlist from Spotify.', { detail: describe(err) })
    }
  }
  requireStatus(receipt, ['pending_review', 'accepted'])
  if (isPastDeadline(receipt)) {
    await expireSubmission(playlist, receipt)
    throw new ReviewError(409, 'deadline_passed', 'The review window closed; the artist was refunded.')
  }
  requireOpenEscrow(receipt)

  const connection = playlist.spotifyPlaylistId ? await getConnection(playlist.id) : null
  if (!connection || !playlist.spotifyPlaylistId) {
    throw new ReviewError(409, 'curator_not_connected', 'The curator has not connected Spotify, so placement cannot be verified.', {
      hint: 'The curator connects once at /api/v1/curator/spotify/connect. Unverified reviews refund at the deadline.',
    })
  }

  let present: boolean
  try {
    present = await playlistHasTrack(connection, playlist.spotifyPlaylistId, receipt.trackUri)
  } catch (err) {
    throw new ReviewError(502, 'spotify_unavailable', 'Could not read the playlist from Spotify.', { detail: describe(err) })
  }
  if (!present) {
    return { verified: false, reason: 'The track is not on the curator’s playlist yet.' }
  }

  let hash: string | null = null
  if (escrowEnabled()) {
    try {
      hash = await releaseReview(receipt.id)
    } catch (err) {
      throw new ReviewError(502, 'escrow_release_failed', 'The track is on the playlist but the escrow release failed. Retry verify.', {
        detail: describe(err),
      })
    }
  }
  const now = new Date().toISOString()
  await update(receipt, {
    status: 'placed',
    escrowCloseTx: hash,
    decidedAt: receipt.decidedAt ?? now,
    statusReason: null,
    // The paid term starts in the cycle the placement is verified in.
    lastCycle: playlist.cycle + termCycles(receipt.term) - 1,
    termCheckedAt: now,
    termPresent: true,
  })
  return { verified: true }
}

/**
 * Refund a review whose deadline passed. Someone else may already have called
 * refund() onchain, so the contract's own state decides what happened.
 */
export async function expireSubmission(playlist: Playlist, receipt: Receipt): Promise<boolean> {
  if (!['pending_review', 'accepted'].includes(receipt.status) || !isPastDeadline(receipt)) return false
  let hash: string | null = null
  if (escrowEnabled() && receipt.escrowOpenTx) {
    const onchain = await getReview(receipt.id)
    if (onchain.status === 'pending') {
      hash = await refundReview(receipt.id)
    } else if (onchain.status === 'released') {
      // Released on time but our record missed it.
      await update(receipt, {
        status: 'placed',
        statusReason: 'release found onchain',
        lastCycle: receipt.lastCycle ?? playlist.cycle + termCycles(receipt.term) - 1,
      })
      return false
    }
  }
  if (receipt.placement.status === 'placed') await unplaceTrack(playlist, receipt.trackUri)
  await update(receipt, {
    status: 'expired',
    escrowCloseTx: hash,
    decidedAt: new Date().toISOString(),
    statusReason: "no verified placement before the deadline; artist refunded",
  })
  return true
}

// --- background work -----------------------------------------------------------

/**
 * Retry escrow opens that did not happen, and refund everything past its
 * deadline. Safe to call by anyone at any time: it only does what the contract
 * would let anyone do, or what the server already owes.
 */
export async function reconcile() {
  const summary = { opened: 0, expired: 0, errors: [] as { id: string; error: string }[] }
  const cache = new Map<string, Playlist | undefined>()
  for (const receipt of await listUnfinished()) {
    try {
      if (!cache.has(receipt.playlistId)) cache.set(receipt.playlistId, await getPlaylist(receipt.playlistId))
      const playlist = cache.get(receipt.playlistId)
      if (!playlist) continue
      if (!receipt.escrowOpenTx && receipt.settled) {
        await openEscrow(receipt)
        if (receipt.escrowOpenTx) summary.opened += 1
      }
      if (await expireSubmission(playlist, receipt)) summary.expired += 1
    } catch (err) {
      summary.errors.push({ id: receipt.id, error: describe(err) })
    }
  }
  return summary
}

/** Load a submission and its playlist, refunding it first if its deadline has passed. */
export async function loadSubmission(id: string): Promise<{ receipt: Receipt; playlist: Playlist } | null> {
  const receipt = await getReceipt(id)
  if (!receipt) return null
  const playlist = await getPlaylist(receipt.playlistId)
  if (!playlist) return null
  if (isPastDeadline(receipt)) {
    await expireSubmission(playlist, receipt).catch(() => false)
  }
  return { receipt, playlist }
}

// --- serialization ---------------------------------------------------------------

const STATUS_NOTE: Record<Receipt['status'], string> = {
  pending_review: 'Paid and held in escrow. Waiting for the curator to accept or reject.',
  accepted: 'The curator accepted. Escrow releases once the track is verified on their playlist.',
  placed: 'Verified on the curator’s playlist. Escrow released to the curator.',
  rejected: 'The curator declined. The artist was refunded in full.',
  expired: 'No verified placement before the deadline. The artist was refunded in full.',
  completed: 'Placed for its full paid term, which has ended. The spot is free again.',
  legacy: 'Sold under v1 (paid placement, before escrow).',
}

export function serializeSubmission(base: string, receipt: Receipt, playlist: Playlist, track: SpotifyTrack | null = null) {
  const open = receipt.status === 'pending_review' || receipt.status === 'accepted'
  const network = networkFor(receipt.network)
  return {
    submission_id: receipt.id,
    receipt_id: receipt.id,
    submission_url: `${base}/api/v1/submissions/${receipt.id}`,
    /** v1 name, kept for clients that read receipt_url */
    receipt_url: `${base}/api/v1/submissions/${receipt.id}`,
    status: receipt.status,
    status_note: STATUS_NOTE[receipt.status],
    status_reason: receipt.statusReason,
    deadline: receipt.deadline,
    decided_at: receipt.decidedAt,
    playlist_id: receipt.playlistId,
    playlist_name: playlist.name,
    cycle: receipt.cycle,
    spot: receipt.spot,
    term: receipt.term,
    term_status: serializeTerm(receipt, playlist),
    track_uri: receipt.trackUri,
    track: track ? serializeTrack(track) : null,
    amount_paid: receipt.amount,
    amount_paid_atomic: receipt.amountAtomic,
    currency: receipt.currency,
    decimals: receipt.decimals,
    payer: receipt.payer,
    payment: {
      method: receipt.paymentMethod,
      network: receipt.network,
      network_name: network.name,
      chain: network.chain,
      settled: receipt.settled,
      transaction: receipt.paymentReference,
      transaction_url: receipt.paymentReference?.startsWith('0x') ? explorerTx(receipt.paymentReference) : null,
    },
    escrow: {
      contract: ESCROW_ADDRESS,
      review_id: escrowId(receipt.id),
      curator_wallet: receipt.curatorWallet,
      refund_to: receipt.payer,
      payout_on_accept: payoutSplit(receipt.amountAtomic),
      open_tx: receipt.escrowOpenTx,
      open_tx_url: receipt.escrowOpenTx?.startsWith('0x') ? explorerTx(receipt.escrowOpenTx) : null,
      close_tx: receipt.escrowCloseTx,
      close_tx_url: explorerTx(receipt.escrowCloseTx),
      note: 'After the deadline, anyone can call refund(review_id) on the contract to return the money to refund_to.',
    },
    added_at: receipt.addedAt,
    spotify: serializePlacement(receipt.placement, playlist, base, receipt.id),
    actions: open
      ? {
          verify: { method: 'POST', url: `${base}/api/v1/submissions/${receipt.id}/verify`, who: 'anyone' },
          accept: { method: 'POST', url: `${base}/api/v1/submissions/${receipt.id}/accept`, who: 'curator' },
          reject: { method: 'POST', url: `${base}/api/v1/submissions/${receipt.id}/reject`, who: 'curator' },
        }
      : null,
    playlist_url: `${base}/api/v1/playlists/${receipt.playlistId}`,
  }
}

/**
 * What an accepted review pays out: the curator's share and Pitch402's fee.
 * Same round-down math as PitchEscrow.release. A refund returns the full amount.
 */
export function payoutSplit(amountAtomic: string) {
  const amount = BigInt(amountAtomic)
  const fee = (amount * BigInt(PLATFORM_FEE_BPS)) / BigInt(10_000)
  const usdc = (v: bigint) => formatUnits(v, USDC_DECIMALS)
  return {
    fee_bps: PLATFORM_FEE_BPS,
    curator: usdc(amount - fee),
    platform_fee: usdc(fee),
    note: 'Taken only when the track is verified and the escrow releases. Rejections and expiries refund the artist in full.',
  }
}
