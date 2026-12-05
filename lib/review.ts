/**
 * The paid-review lifecycle, v3. See docs/REVIEWS.md.
 *
 *   pay ──> pending_review ──accept (note)──────────────> accepted   curator paid, track added to their playlist
 *                │          ──decline (feedback + fit)──> declined   curator paid, artist gets the feedback
 *                │          ──curator passes────────────> cancelled  artist refunded in full
 *                └──────────no decision by the deadline─> expired    artist refunded in full
 *
 * Three rules shape everything here:
 *
 * 1. The curator is paid for a decision, never for a placement. Accept and
 *    decline pay the same, so saying yes is not the way to get paid. This is
 *    what SubmitHub and Groover do, and what keeps this pay-for-review rather
 *    than pay-for-placement.
 * 2. A decision is only valid with real feedback (lib/feedback.ts). Its hash
 *    goes onchain in the same transaction that pays the curator.
 * 3. The artist's refund never depends on this file. After the deadline anyone
 *    can call refund() on the contract. The server does it too, so nobody has to.
 */
import { type Address, type Hex } from 'viem'
import {
  DEFAULT_CURATOR_WALLET,
  ESCROW_ADDRESS,
  REVIEW_WINDOW_HOURS,
  REVIEW_WINDOW_OVERRIDE_MINUTES,
  networkFor,
} from '@/config/pitch402.config'
import {
  EscrowError,
  cancelReview,
  decideReview,
  escrowEnabled,
  escrowId,
  explorerTx,
  getReview,
  openReview,
  readClient,
  refundReview,
} from '@/lib/escrow'
import { checkTerm, serializeTerm } from '@/lib/cycle'
import { feedbackHash, feedbackPreimage, parseDecision, ratingMessage, type DecisionInput } from '@/lib/feedback'
import { payoutSplit, type Fee } from '@/lib/fees'
import { placeTrack, serializePlacement } from '@/lib/placement'
import { SpotifyError, serializeTrack, type SpotifyTrack } from '@/lib/spotify'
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
      hint: 'Retry shortly. Stranded payments are re-opened by GET /api/v1/cron/reviews.',
      status_reason: receipt.statusReason,
    })
  }
}

async function requireBeforeDeadline(playlist: Playlist, receipt: Receipt): Promise<void> {
  if (isPastDeadline(receipt)) {
    await expireSubmission(playlist, receipt)
    throw new ReviewError(409, 'deadline_passed', 'The review window closed with no decision; the artist was refunded.')
  }
}

/**
 * Record a valid decision and pay the curator for it, accept or decline.
 * Onchain first: if the payment does not go through, nothing changes here and
 * the curator can retry. On accept, the track is then added to the playlist.
 */
async function decide(playlist: Playlist, receipt: Receipt, d: DecisionInput) {
  requireStatus(receipt, ['pending_review'])
  await requireBeforeDeadline(playlist, receipt)
  requireOpenEscrow(receipt)

  const hash = feedbackHash(receipt.id, d)
  let tx: string | null = null
  if (escrowEnabled()) {
    try {
      tx = await decideReview(receipt.id, d.accepted, hash)
    } catch (err) {
      throw new ReviewError(502, 'escrow_decide_failed', 'Could not record the decision onchain. Nothing changed; retry.', {
        detail: describe(err),
      })
    }
  }
  await update(receipt, {
    status: d.accepted ? 'accepted' : 'declined',
    escrowCloseTx: tx,
    decidedAt: new Date().toISOString(),
    statusReason: null,
    feedback: { accepted: d.accepted, text: d.text, fitRating: d.fitRating, hash },
  })
  // Accepting means the track goes on the playlist now. A Spotify failure is
  // recorded on the submission and retried by accepting again; it
  // never undoes the decision, which was paid for.
  if (d.accepted) await placeTrack(playlist, receipt)
  return { decided: true, accepted: d.accepted, feedback_hash: hash }
}

function parsed(accepted: boolean, body: Record<string, unknown>): DecisionInput {
  const result = parseDecision(accepted, body)
  if ('error' in result) {
    throw new ReviewError(400, 'invalid_feedback', result.error, {
      rules: {
        decline: { feedback_min_words: result.rules.declineMinWords, fit_rating: `${result.rules.fitMin}-${result.rules.fitMax}, required` },
        accept: { note_min_words: result.rules.acceptMinWords, fit_rating: 'optional' },
        max_chars: result.rules.maxChars,
      },
    })
  }
  return result.decision
}

/** The curator says yes, with a note. They are paid, and the track is added to their playlist. */
export async function acceptSubmission(playlist: Playlist, receipt: Receipt, body: Record<string, unknown>) {
  // Already accepted but the Spotify write failed: accepting again retries it, free.
  if (receipt.status === 'accepted' && receipt.placement.status !== 'placed') {
    await placeTrack(playlist, receipt)
    return { decided: true, accepted: true, retried_placement: true }
  }
  return decide(playlist, receipt, parsed(true, body))
}

/** The curator says no, with written feedback and a fit rating. They are paid for the review. */
export async function rejectSubmission(playlist: Playlist, receipt: Receipt, body: Record<string, unknown>) {
  return decide(playlist, receipt, parsed(false, body))
}

/**
 * The curator passes without reviewing (not their genre, a conflict, the
 * track is unavailable). The artist is refunded in full and the slot freed.
 */
export async function cancelSubmission(playlist: Playlist, receipt: Receipt, reason: string | null) {
  requireStatus(receipt, ['pending_review'])
  requireOpenEscrow(receipt)
  let tx: string | null = null
  if (escrowEnabled()) {
    try {
      tx = await cancelReview(receipt.id)
    } catch (err) {
      throw new ReviewError(502, 'escrow_refund_failed', 'Could not refund the artist onchain. Nothing changed.', {
        detail: describe(err),
      })
    }
  }
  await update(receipt, {
    status: 'cancelled',
    escrowCloseTx: tx,
    decidedAt: new Date().toISOString(),
    statusReason: reason ? `cancelled by curator: ${reason}` : 'cancelled by curator before reviewing',
  })
  return { cancelled: true, refunded: true }
}

/**
 * Is an accepted track still on the curator's playlist? Anyone may ask: the
 * answer comes from Spotify, not from the caller. Payment never depends on it.
 */
export async function verifySubmission(playlist: Playlist, receipt: Receipt) {
  if (receipt.status === 'pending_review') {
    return { checked: false, reason: 'Waiting for the curator’s decision.' }
  }
  if (receipt.status !== 'accepted' && receipt.status !== 'placed') {
    return { checked: false, reason: `submission is ${receipt.status}; there is no placement to check` }
  }
  try {
    return { checked: true, term_check: await checkTerm(playlist, receipt) }
  } catch (err) {
    throw new ReviewError(502, 'spotify_unavailable', 'Could not read the playlist from Spotify.', { detail: describe(err) })
  }
}

/**
 * The paying artist rates the feedback they got, 1 to 5. Signed by the wallet
 * that paid, so only the artist (or their agent) can rate, once.
 */
export async function rateFeedback(receipt: Receipt, usefulness: unknown, signature: unknown) {
  requireStatus(receipt, ['accepted', 'declined'])
  if (receipt.artistRating !== null) {
    throw new ReviewError(409, 'already_rated', 'This feedback has already been rated.', { rating: receipt.artistRating })
  }
  if (typeof usefulness !== 'number' || !Number.isInteger(usefulness) || usefulness < 1 || usefulness > 5) {
    throw new ReviewError(400, 'invalid_rating', 'usefulness must be a whole number from 1 to 5')
  }
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    throw new ReviewError(400, 'invalid_signature', 'signature must be a 0x hex signature of the rating message', {
      sign_this: ratingMessage(receipt.id, usefulness),
    })
  }
  if (!receipt.payer) {
    throw new ReviewError(409, 'payer_unknown', 'The paying wallet is not recorded, so a rating cannot be checked.')
  }
  const message = ratingMessage(receipt.id, usefulness)
  let valid = false
  try {
    // Handles plain EOAs and smart-contract wallets (ERC-1271 / ERC-6492).
    valid = await readClient().verifyMessage({ address: receipt.payer as Address, message, signature: signature as Hex })
  } catch {
    valid = false
  }
  if (!valid) {
    throw new ReviewError(403, 'not_the_payer', 'The signature is not from the wallet that paid for this review.', {
      payer: receipt.payer,
      sign_this: message,
    })
  }
  await update(receipt, { artistRating: usefulness, artistRatedAt: new Date().toISOString() })
  return { rated: true, usefulness }
}

/**
 * Refund a review whose deadline passed with no decision. Someone else may
 * already have called refund() onchain, so the contract's own state decides.
 */
export async function expireSubmission(playlist: Playlist, receipt: Receipt): Promise<boolean> {
  if (receipt.status !== 'pending_review' || !isPastDeadline(receipt)) return false
  let tx: string | null = null
  if (escrowEnabled() && receipt.escrowOpenTx) {
    const onchain = await getReview(receipt.id)
    if (onchain.status === 'pending') {
      tx = await refundReview(receipt.id)
    } else if (onchain.status === 'decided') {
      // Decided on time onchain, but our record of it was lost.
      await update(receipt, {
        status: onchain.accepted ? 'accepted' : 'declined',
        statusReason: 'decision found onchain; its feedback text was not recorded here',
      })
      return false
    }
  }
  await update(receipt, {
    status: 'expired',
    escrowCloseTx: tx,
    decidedAt: new Date().toISOString(),
    statusReason: 'no decision before the deadline; artist refunded in full',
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
  pending_review: 'Paid and held in escrow. Waiting for the curator’s decision.',
  accepted: 'The curator accepted, with a note, and was paid for the review. The track is added to their playlist.',
  declined: 'The curator declined, with written feedback and a fit rating, and was paid for the review.',
  cancelled: 'The curator passed without reviewing. The artist was refunded in full.',
  expired: 'No decision before the deadline. The artist was refunded in full.',
  placed: 'v2: verified on the curator’s playlist, escrow released to the curator.',
  rejected: 'v2: the curator declined and the artist was refunded in full.',
  completed: 'v2: placed for its full paid term, which has ended.',
  legacy: 'Sold under v1 (paid placement, before escrow).',
}

function serializeDecision(receipt: Receipt, base: string) {
  const f = receipt.feedback
  if (!f) return null
  return {
    accepted: f.accepted,
    feedback: f.text,
    fit_rating: f.fitRating,
    feedback_hash: f.hash,
    hash_preimage: feedbackPreimage(receipt.id, { accepted: f.accepted, text: f.text, fitRating: f.fitRating }),
    verify_hash: 'keccak256(utf8(hash_preimage)) equals feedback_hash, which is in the ReviewDecided event of escrow.close_tx.',
    artist_rating: receipt.artistRating,
    artist_rated_at: receipt.artistRatedAt,
    rate:
      receipt.artistRating === null
        ? {
            method: 'POST',
            url: `${base}/api/v1/submissions/${receipt.id}/rate`,
            who: 'the paying wallet',
            body: { usefulness: '1-5', signature: 'personal_sign of message, from the wallet that paid' },
            message: ratingMessage(receipt.id, 0).replace(' 0 out of 5', ' <usefulness> out of 5'),
          }
        : null,
  }
}

/**
 * The public view of a submission. `fee` comes from lib/fees (feeFor or
 * feesFor): the rate read from the escrow contract, not configuration.
 */
export function serializeSubmission(base: string, receipt: Receipt, playlist: Playlist, track: SpotifyTrack | null, fee: Fee) {
  const pending = receipt.status === 'pending_review'
  const network = networkFor(receipt.network)
  const url = `${base}/api/v1/submissions/${receipt.id}`
  return {
    submission_id: receipt.id,
    receipt_id: receipt.id,
    submission_url: url,
    /** v1 name, kept for clients that read receipt_url */
    receipt_url: url,
    status: receipt.status,
    status_note: STATUS_NOTE[receipt.status],
    status_reason: receipt.statusReason,
    deadline: receipt.deadline,
    decided_at: receipt.decidedAt,
    decision: serializeDecision(receipt, base),
    playlist_id: receipt.playlistId,
    playlist_name: playlist.name,
    cycle: receipt.cycle,
    slot: receipt.spot,
    /** v2 name for slot */
    spot: receipt.spot,
    term: receipt.term,
    term_status: serializeTerm(receipt, playlist),
    track_uri: receipt.trackUri,
    track: track ? serializeTrack(track) : null,
    ai_usage: receipt.aiUsage,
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
      payout_on_decision: payoutSplit(receipt.amountAtomic, fee),
      open_tx: receipt.escrowOpenTx,
      open_tx_url: receipt.escrowOpenTx?.startsWith('0x') ? explorerTx(receipt.escrowOpenTx) : null,
      close_tx: receipt.escrowCloseTx,
      close_tx_url: explorerTx(receipt.escrowCloseTx),
      note: 'The curator is paid when they decide, accept or decline. After the deadline with no decision, anyone can call refund(review_id) on the contract to return the money to refund_to.',
    },
    added_at: receipt.addedAt,
    spotify: serializePlacement(receipt.placement, playlist, base, receipt.id),
    actions: pending
      ? {
          accept: {
            method: 'POST',
            url: `${url}/accept`,
            who: 'curator',
            body: { note: 'at least 3 words to the artist', fit_rating: 'optional, 1-5' },
          },
          reject: {
            method: 'POST',
            url: `${url}/reject`,
            who: 'curator',
            body: { feedback: 'at least 20 words the artist can use', fit_rating: '1-5, required' },
          },
          cancel: { method: 'POST', url: `${url}/cancel`, who: 'curator', note: 'Pass without reviewing; refunds the artist in full.' },
        }
      : receipt.status === 'accepted' || receipt.status === 'placed'
        ? { verify: { method: 'POST', url: `${url}/verify`, who: 'anyone', note: 'Checks the curator’s playlist for the track now.' } }
        : null,
    playlist_url: `${base}/api/v1/playlists/${receipt.playlistId}`,
  }
}
