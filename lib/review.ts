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
import { erc20Abi, parseEventLogs, type Address, type Hex } from 'viem'
import {
  COMPLAINTS,
  DEFAULT_CURATOR_WALLET,
  DUPLICATE_FEEDBACK,
  NETWORKS,
  ESCROW_ADDRESS,
  REVIEW_WINDOW_HOURS,
  REVIEW_WINDOW_OVERRIDE_MINUTES,
  networkFor,
} from '@/config/pitch402.config'
import {
  EscrowError,
  cancelReview,
  decideReview,
  decideReviewWithSwap,
  escrowEnabled,
  escrowId,
  explorerTx,
  getReview,
  openReview,
  readClient,
  refundReview,
} from '@/lib/escrow'
import { checkTerm, serializeTerm } from '@/lib/cycle'
import {
  COMPLAINT_REASONS,
  complaintMessage,
  complaintReasonLabel,
  feedbackHash,
  feedbackPreimage,
  findNearDuplicate,
  isComplaintReason,
  parseDecision,
  ratingMessage,
  type DecisionInput,
} from '@/lib/feedback'
import { feeFor, payoutSplit, type Fee } from '@/lib/fees'
import { buildPayoutSwap } from '@/lib/uniswap-router'
import { placeTrack, serializePlacement } from '@/lib/placement'
import { SpotifyError, serializeTrack, type SpotifyTrack } from '@/lib/spotify'
import {
  getPlaylist,
  getReceipt,
  listSubmissions,
  listUnfinished,
  playlistIdsForCurator,
  updateSubmission,
  type Playlist,
  type Payout,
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
 * Refuse feedback that nearly repeats feedback this curator already gave, on
 * any of their playlists. Checked before any money moves: the artist paid for
 * a review of their track, not a template. Short notes are never compared.
 */
async function requireOriginal(playlist: Playlist, receipt: Receipt, d: DecisionInput) {
  const ids = playlist.curatorId ? await playlistIdsForCurator(playlist.curatorId) : [playlist.id]
  const earlier = (await listSubmissions(ids))
    .filter((r) => r.id !== receipt.id && r.feedback)
    .map((r) => ({ id: r.id, text: r.feedback!.text }))
  const dup = findNearDuplicate(d.text, earlier)
  if (dup) {
    throw new ReviewError(
      400,
      'duplicate_feedback',
      'This feedback is nearly identical to feedback you already gave. Write it for this track. Nothing was paid or recorded.',
      {
        similar_to: dup.id,
        similarity: Math.round(dup.similarity * 100) / 100,
        threshold: DUPLICATE_FEEDBACK.threshold,
      },
    )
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
  await requireOriginal(playlist, receipt, d)

  const hash = feedbackHash(receipt.id, d)
  let tx: string | null = null
  let payout: Payout | null = null
  if (escrowEnabled()) {
    // The curator chose ETH or WETH: build the Uniswap swap of their share
    // first. If it cannot be built, they are paid in USDC as usual and the
    // reason is recorded; the decision never waits on a swap.
    const plan = playlist.payoutToken === 'USDC' ? null : await planPayout(receipt, playlist.payoutToken)
    try {
      if (plan && 'swap' in plan) {
        const r = await decideReviewWithSwap(receipt.id, d.accepted, hash, plan.swap)
        tx = r.hash
        payout =
          r.outcome.status === 'swapped'
            ? { token: plan.token, status: 'swapped', usdcIn: r.outcome.usdcIn, amountOut: r.outcome.amountOut, minOut: plan.swap.minOut.toString(), reason: null }
            : { token: plan.token, status: 'fell_back', usdcIn: plan.usdcIn, amountOut: null, minOut: plan.swap.minOut.toString(), reason: r.outcome.reason }
      } else {
        tx = await decideReview(receipt.id, d.accepted, hash)
        payout = plan
          ? { token: plan.token, status: 'fell_back', usdcIn: null, amountOut: null, minOut: null, reason: plan.error }
          : { token: 'USDC', status: 'usdc', usdcIn: null, amountOut: null, minOut: null, reason: null }
      }
    } catch (err) {
      throw new ReviewError(502, 'escrow_decide_failed', 'Could not record the decision onchain. Nothing changed; retry.', {
        detail: describe(err),
      })
    }
  }
  await update(receipt, {
    status: d.accepted ? 'accepted' : 'declined',
    escrowCloseTx: tx,
    payout,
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

/**
 * The Uniswap swap for a curator paid in ETH or WETH (escrow v4
 * decideWithSwap): exactly the curator's share, after the fee rate fixed onchain
 * when the review opened, from the escrow to the curator, with a minimum
 * output from QuoterV2 less slippage. The contract checks the outcome itself
 * and pays USDC if the minimum is not met.
 */
async function planPayout(
  receipt: Receipt,
  token: 'ETH' | 'WETH',
): Promise<
  | { token: 'ETH' | 'WETH'; usdcIn: string; swap: { tokenOut: Address; minOut: bigint; routerCalldata: Hex } }
  | { token: 'ETH' | 'WETH'; error: string }
> {
  if (!receipt.curatorWallet) return { token, error: 'no curator wallet' }
  try {
    const fee = await feeFor(receipt)
    const amount = BigInt(receipt.amountAtomic)
    const share = amount - (amount * BigInt(fee.bps)) / BigInt(10_000)
    const built = await buildPayoutSwap(receipt.curatorWallet as Address, share, token)
    return {
      token,
      usdcIn: share.toString(),
      swap: { tokenOut: built.tokenOut, minOut: built.minOut, routerCalldata: built.routerCalldata },
    }
  } catch (err) {
    return { token, error: `could not build the Uniswap payout: ${describe(err)}` }
  }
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

// --- complaints ------------------------------------------------------------------

/** When the payer can no longer complain about this review, or null if it is not decided. */
export function complaintWindowEnds(receipt: Receipt): string | null {
  if (receipt.status !== 'accepted' && receipt.status !== 'declined') return null
  if (!receipt.decidedAt) return null
  return new Date(Date.parse(receipt.decidedAt) + COMPLAINTS.windowDays * 86_400_000).toISOString()
}

async function signedByPayer(receipt: Receipt, message: string, signature: unknown): Promise<boolean> {
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(signature)) return false
  try {
    return await readClient().verifyMessage({ address: receipt.payer as Address, message, signature: signature as Hex })
  } catch {
    return false
  }
}

/**
 * The paying wallet reports a review that was not done properly: copy-pasted,
 * not listened to, incoherent, or abusive. Signed, once, within
 * COMPLAINTS.windowDays of the decision. Disagreeing with a "no" is not a
 * reason: the artist paid for an honest answer, not a yes.
 */
export async function fileComplaint(receipt: Receipt, reason: unknown, details: unknown, signature: unknown) {
  requireStatus(receipt, ['accepted', 'declined'])
  if (receipt.complaint) {
    throw new ReviewError(409, 'already_complained', 'A complaint was already filed for this review.', {
      complaint_status: receipt.complaint.status,
    })
  }
  const ends = complaintWindowEnds(receipt)
  if (!ends || Date.now() > Date.parse(ends)) {
    throw new ReviewError(409, 'complaint_window_closed', `Complaints can be filed up to ${COMPLAINTS.windowDays} days after the decision.`, {
      window_ended_at: ends,
    })
  }
  if (!isComplaintReason(reason)) {
    throw new ReviewError(400, 'invalid_reason', 'reason must be one of the listed ids. Disagreeing with the decision is not a valid complaint.', {
      reasons: COMPLAINT_REASONS,
    })
  }
  let cleanDetails: string | null = null
  if (details !== undefined && details !== null) {
    if (typeof details !== 'string' || details.length > COMPLAINTS.detailsMaxChars) {
      throw new ReviewError(400, 'invalid_details', `details must be text of at most ${COMPLAINTS.detailsMaxChars} characters`)
    }
    cleanDetails = details.trim() || null
  }
  if (!receipt.payer) {
    throw new ReviewError(409, 'payer_unknown', 'The paying wallet is not recorded, so a complaint cannot be checked.')
  }
  const message = complaintMessage(receipt.id, reason)
  if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]+$/.test(signature)) {
    throw new ReviewError(400, 'invalid_signature', 'signature must be a 0x hex signature of the complaint message', {
      sign_this: message,
    })
  }
  if (!(await signedByPayer(receipt, message, signature))) {
    throw new ReviewError(403, 'not_the_payer', 'The signature is not from the wallet that paid for this review.', {
      payer: receipt.payer,
      sign_this: message,
    })
  }
  await update(receipt, {
    complaint: {
      reason,
      details: cleanDetails,
      filedAt: new Date().toISOString(),
      signature,
      status: 'open',
      resolvedAt: null,
      resolutionNote: null,
      refundTx: null,
    },
  })
  return { complained: true, reason }
}

/**
 * Check that `tx` moved at least the review's price in USDC to the paying
 * wallet on Base Sepolia. An upheld complaint is only recorded with a refund
 * anyone can see onchain.
 */
async function verifyRefund(receipt: Receipt, tx: string): Promise<void> {
  const usdc = NETWORKS['base-sepolia'].asset.address
  if (!usdc || !receipt.payer) throw new ReviewError(409, 'refund_unverifiable', 'No USDC address or payer to check the refund against.')
  let logs
  try {
    const r = await readClient().getTransactionReceipt({ hash: tx as Hex })
    if (r.status !== 'success') throw new ReviewError(400, 'refund_not_verified', 'The refund transaction reverted.')
    logs = parseEventLogs({ abi: erc20Abi, eventName: 'Transfer', logs: r.logs })
  } catch (err) {
    if (err instanceof ReviewError) throw err
    throw new ReviewError(400, 'refund_not_verified', 'Could not find that transaction on Base Sepolia.', { detail: describe(err) })
  }
  const paid = logs
    .filter((l) => l.address.toLowerCase() === usdc.toLowerCase() && l.args.to.toLowerCase() === receipt.payer!.toLowerCase())
    .reduce((sum, l) => sum + l.args.value, BigInt(0))
  if (paid < BigInt(receipt.amountAtomic)) {
    throw new ReviewError(400, 'refund_not_verified', `The transaction must send at least ${receipt.amount} USDC to the paying wallet.`, {
      payer: receipt.payer,
      found_atomic: paid.toString(),
      needed_atomic: receipt.amountAtomic,
    })
  }
}

/**
 * The operator rules on a complaint. Upheld means the review was not a real
 * review: Pitch402 refunds the artist from its own fee revenue first, then
 * records the ruling with that transaction. The curator keeps the escrow
 * payout (it already happened), but the upheld complaint is on their record
 * and enough of them suspend their playlists.
 */
export async function resolveComplaint(receipt: Receipt, upheld: unknown, note: unknown, refundTx: unknown) {
  const c = receipt.complaint
  if (!c) throw new ReviewError(404, 'no_complaint', 'No complaint was filed for this review.')
  if (c.status !== 'open') throw new ReviewError(409, 'already_resolved', `This complaint was already ${c.status}.`)
  if (typeof upheld !== 'boolean') throw new ReviewError(400, 'invalid_ruling', 'upheld must be true or false')
  if (typeof note !== 'string' || note.trim().length < 10) {
    throw new ReviewError(400, 'invalid_note', 'note must explain the ruling to the artist and the curator (at least 10 characters)')
  }
  let tx: string | null = null
  if (upheld) {
    if (typeof refundTx !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(refundTx)) {
      throw new ReviewError(400, 'refund_required', 'Upholding needs refund_tx: the transaction that returned the price to the paying wallet.', {
        refund_to: receipt.payer,
        amount: receipt.amount,
      })
    }
    await verifyRefund(receipt, refundTx)
    tx = refundTx
  }
  await update(receipt, {
    complaint: {
      ...c,
      status: upheld ? 'upheld' : 'dismissed',
      resolvedAt: new Date().toISOString(),
      resolutionNote: note.trim(),
      refundTx: tx,
    },
  })
  return { resolved: true, upheld }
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

function serializeComplaint(receipt: Receipt) {
  const c = receipt.complaint
  if (!c) return null
  return {
    reason: c.reason,
    reason_label: complaintReasonLabel(c.reason),
    details: c.details,
    filed_at: c.filedAt,
    status: c.status,
    resolved_at: c.resolvedAt,
    resolution_note: c.resolutionNote,
    refund_tx: c.refundTx,
    refund_tx_url: c.refundTx ? explorerTx(c.refundTx) : null,
  }
}

function complainAction(receipt: Receipt, base: string) {
  if (receipt.complaint) return null
  const ends = complaintWindowEnds(receipt)
  if (!ends || Date.now() > Date.parse(ends)) return null
  return {
    method: 'POST',
    url: `${base}/api/v1/submissions/${receipt.id}/complain`,
    who: 'the paying wallet',
    body: { reason: 'one of reasons[].id', details: `optional, at most ${COMPLAINTS.detailsMaxChars} characters`, signature: 'personal_sign of message, from the wallet that paid' },
    reasons: COMPLAINT_REASONS,
    message: complaintMessage(receipt.id, '<reason>'),
    window_ends_at: ends,
    not_valid: 'Disagreeing with the decision is not a valid complaint. You paid for an honest answer, not a yes.',
    what_happens: 'Pitch402 reviews it. If upheld, you are refunded in full from Pitch402’s fee revenue and the complaint goes on the curator’s public record.',
  }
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
    complain: complainAction(receipt, base),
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
    complaint: serializeComplaint(receipt),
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
      // Paid with ETH: the Uniswap swap into USDC that came first, checked onchain (lib/funding.ts).
      funding: receipt.funding
        ? {
            paid_with: receipt.funding.token,
            amount_in_atomic: receipt.funding.amountIn,
            amount_in: (Number(receipt.funding.amountIn) / 1e18).toString(),
            usdc_out_atomic: receipt.funding.usdcOut,
            swap_tx: receipt.funding.tx,
            swap_tx_url: explorerTx(receipt.funding.tx),
            swapped_at: receipt.funding.swappedAt,
          }
        : null,
      record_funding_url: receipt.funding ? null : `${url}/funding`,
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
      // How the curator was paid: USDC, or the token they chose through Uniswap (docs/UNISWAP.md).
      payout: receipt.payout
        ? {
            token_chosen: receipt.payout.token,
            status: receipt.payout.status,
            paid_in: receipt.payout.status === 'swapped' ? receipt.payout.token : 'USDC',
            usdc_in_atomic: receipt.payout.usdcIn,
            amount_out_atomic: receipt.payout.amountOut,
            min_out_atomic: receipt.payout.minOut,
            reason: receipt.payout.reason,
          }
        : null,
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
