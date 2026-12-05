import { NextRequest, NextResponse } from 'next/server'
import { withX402 } from '@x402/next'
import { decodePaymentSignatureHeader } from '@x402/core/http'
import {
  COMPLAINTS,
  DEFAULT_TERM,
  REVIEW_WINDOW_HOURS,
  isPurchasableTerm,
  networkFor,
  type AiUsage,
  type NetworkConfig,
  type Term,
} from '@/config/pitch402.config'
import { checkAiUsage } from '@/lib/listing'
import { baseUrl, error, json } from '@/lib/http'
import { priceFor, serializePrice, type Price } from '@/lib/pricing'
import {
  CycleChangedError,
  SpotTakenError,
  getPlaylist,
  setWaitlistClaim,
  isTaken,
  nextFreeSpot,
  releaseSpot,
  sellSpot,
  type Playlist,
  type Receipt,
  type WaitlistEntry,
} from '@/lib/store'
import { cycleEnd, priorityEntry, priorityFor, type Priority } from '@/lib/cycle'
import { normalizeTrackUri, trackIdFrom } from '@/lib/track'
import { curatorWalletFor, reviewDeadline, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'
import { curatorSuspended } from '@/lib/trust'
import { escrowEnabled, escrowVersionMismatch } from '@/lib/escrow'
import { acceptsList, resolveNetwork } from '@/lib/networks'
import { SpotifyError, getTrack, serializeTrack, spotifyConfigured, type SpotifyTrack } from '@/lib/spotify'
import {
  assetPrice,
  canSettle,
  ensureX402Ready,
  payTo,
  rememberPendingSettlement,
  resourceServer,
  x402Enabled,
} from '@/lib/x402'

export const dynamic = 'force-dynamic'

/** Must match the served path exactly or withX402 skips payment protection. */
const ROUTE_PATTERN = '/api/v1/playlists/[id]/spots/[n]'

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string; n: string }> }) {
  const { id, n } = await params
  const base = baseUrl(req)

  const mismatch = escrowVersionMismatch()
  if (mismatch) {
    console.error(`[escrow] ${mismatch}`)
    return error(503, 'escrow_not_current', 'Reviews are paused while the server switches escrow contracts. Nothing was charged; try again shortly.')
  }

  const playlist = await getPlaylist(id)
  if (!playlist) {
    return error(404, 'playlist_not_found', `no playlist with id "${id}"`)
  }

  // Too many upheld complaints about this curator's reviews: nobody pays them
  // for a review until the oldest ones age out of the window. Checked before
  // the 402, so nothing is charged.
  if (await curatorSuspended(playlist.curatorId)) {
    return error(403, 'curator_suspended', `This curator has ${COMPLAINTS.suspendAt} or more upheld complaints in ${COMPLAINTS.suspendWindowDays} days, so their reviews cannot be bought right now. Nothing was charged.`, {
      curator_profile: playlist.curatorId ? `${base}/api/v1/curators/${playlist.curatorId}` : null,
    })
  }

  if (!/^\d+$/.test(n)) {
    return error(400, 'invalid_spot', 'the slot number must be a whole number', { got: n })
  }
  const spot = Number(n)
  if (spot < 1 || spot > playlist.spotsPerCycle) {
    return error(400, 'invalid_spot', `the slot number must be between 1 and ${playlist.spotsPerCycle}`, { got: spot })
  }

  if (playlist.status === 'full') {
    return error(409, 'cycle_full', `every review slot in cycle ${playlist.cycle} is taken`, {
      cycle: playlist.cycle,
      next_cycle_opens_at: cycleEnd(playlist),
      next_action: {
        method: 'POST',
        url: `${base}/api/v1/playlists/${playlist.id}/waitlist`,
        body: { wallet: '0x<the wallet you will pay from>', track_uri: 'spotify:track:<id>', term: 'cycle' },
        description: 'Join the next cycle’s waitlist for free. You pay through x402 when it opens.',
      },
    })
  }
  if (playlist.status !== 'open') {
    return error(409, 'cycle_closed', `this cycle is ${playlist.status}`, { next_action: null })
  }

  // Read the body once here: the x402 wrapper may also inspect the request, and
  // a body can only be consumed a single time.
  const raw = await req.text()
  const body = parseBody(raw)
  if (body === null) {
    return error(400, 'invalid_body', 'body must be JSON')
  }

  // Term can come from the query string or the body. The query string wins,
  // because the paid flow prices the request before the body is in play.
  const queryTerm = req.nextUrl.searchParams.get('term')
  const bodyTerm = body.term === undefined ? null : body.term
  if (bodyTerm !== null && typeof bodyTerm !== 'string') {
    return error(400, 'invalid_term', 'term must be "cycle"', { got: bodyTerm })
  }
  if (queryTerm !== null && bodyTerm !== null && queryTerm !== bodyTerm) {
    return error(400, 'term_conflict', 'term in the query string and the body disagree', {
      query: queryTerm,
      body: bodyTerm,
      hint: 'Send term in the query string for paid requests.',
    })
  }
  const termValue = queryTerm ?? bodyTerm ?? DEFAULT_TERM
  if (!isPurchasableTerm(termValue)) {
    return error(400, 'term_not_offered', 'Only "cycle" is sold. A review buys a decision, not time on the playlist.', {
      got: termValue,
      hint: 'Drop term, or send term=cycle. How long an accepted track stays is the curator’s choice, recorded publicly.',
    })
  }
  const term: Term = termValue

  const ai = checkAiUsage(playlist.aiPolicy, body.ai_usage)
  if ('code' in ai) {
    return error(400, ai.code, ai.message, { ai_policy: playlist.aiPolicy, got: body.ai_usage ?? null })
  }

  const resolvedNetwork = resolveNetwork(req.nextUrl.searchParams.get('network'), body.network)
  if ('error' in resolvedNetwork) {
    return error(
      400,
      resolvedNetwork.error === 'conflict' ? 'network_conflict' : 'invalid_network',
      resolvedNetwork.error === 'conflict'
        ? 'network in the query string and the body disagree'
        : 'network must be one of base-sepolia, hsk-testnet',
      { got: resolvedNetwork.got },
    )
  }
  const network = networkFor(resolvedNetwork.network)

  // Reject a taken spot before any payment is described or charged.
  if (isTaken(playlist, spot)) {
    return takenResponse(base, playlist, spot, term)
  }

  const trackUri = normalizeTrackUri(body.track_uri)
  if (!trackUri) {
    return error(400, 'invalid_track_uri', 'track_uri must be a Spotify track URI, URL, or 22-character track id', {
      got: body.track_uri ?? null,
      example: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
    })
  }

  const buyer = typeof body.buyer === 'string' && body.buyer.trim() ? body.buyer.trim() : null

  // Resolve the track before anyone is charged. Shape validation above only
  // proves the id is well formed; this proves Spotify actually has it. Taking
  // money for a track that can never be placed is the one failure the buyer
  // cannot fix afterwards.
  let track: SpotifyTrack | null = null
  if (spotifyConfigured()) {
    try {
      track = await getTrack(trackIdFrom(trackUri))
      if (track === null) {
        return error(400, 'track_not_found', 'Spotify has no track with that id.', {
          track_uri: trackUri,
          hint: 'Copy the track link from Spotify: Share > Copy Song Link.',
        })
      }
    } catch (err) {
      // Spotify being unreachable is our problem, not the buyer's. Let the sale
      // proceed unverified rather than refusing a valid track over an outage.
      track = null
      if (!(err instanceof SpotifyError)) throw err
    }
  }

  // Price snapshot. Stored as paid and never recomputed, so a later price
  // change cannot reprice a review someone already bought.
  const price = priceFor(playlist.pricing)

  // The first hours of a cycle belong to its waitlist. Who is paying is only
  // known once a payment is attached, so the check itself runs in the paid
  // handler, before anything settles.
  const priority = await priorityFor(playlist)

  const purchase = { spot, trackUri, buyer, term, price, network, track, priority, aiUsage: ai.usage }

  // Escrow pays the curator's wallet on success. Without one there is nobody
  // to pay, so refuse before any money moves.
  if (escrowEnabled() && !curatorWalletFor(playlist)) {
    return error(503, 'curator_wallet_missing', 'This playlist has no payout wallet, so reviews cannot be opened yet.', {
      hint: 'Set PITCH402_CURATOR_WALLET, or a curator_wallet on the playlist.',
    })
  }

  // Advertised network with no facilitator: say so plainly instead of issuing
  // payment requirements nobody can settle.
  if (!canSettle(network)) {
    return settlementUnavailableResponse(base, playlist, purchase)
  }

  // No payout address configured — describe the payment we would want rather
  // than handing x402 an unusable route config.
  if (!x402Enabled()) {
    return unconfiguredPaymentResponse(base, playlist, purchase)
  }

  return paidPost(req, raw, base, playlist, purchase)
}

type Purchase = {
  spot: number
  trackUri: string
  buyer: string | null
  term: Term
  price: Price
  network: NetworkConfig
  /** resolved catalog details, or null when Spotify could not be reached */
  track: SpotifyTrack | null
  priority: Priority
  aiUsage: AiUsage
}

/**
 * The real x402 path. withX402 answers 402 with signed payment requirements
 * when no payment is attached, verifies an attached payment before the handler
 * runs, and settles only after the handler returns a status below 400 — so a
 * spot that gets taken in the meantime returns 409 and nothing is charged.
 */
async function paidPost(
  req: NextRequest,
  raw: string,
  base: string,
  playlist: Playlist,
  purchase: Purchase,
): Promise<Response> {
  const address = payTo()
  if (!address) return unconfiguredPaymentResponse(base, playlist, purchase)

  try {
    await ensureX402Ready()
  } catch (err) {
    return error(503, 'facilitator_unavailable', 'could not reach the x402 facilitator', {
      facilitator: purchase.network.facilitator,
      detail: err instanceof Error ? err.message : String(err),
    })
  }

  const resource = `${base}/api/v1/playlists/${playlist.id}/spots/${purchase.spot}`
  let receiptId: string | null = null
  let claimed: WaitlistEntry | null = null

  const handler = async (): Promise<NextResponse> => {
    // Re-check under the verified payment: another buyer may have taken it.
    if (isTaken(playlist, purchase.spot)) {
      const taken = await takenResponse(base, playlist, purchase.spot, purchase.term).json()
      return NextResponse.json(taken, { status: 409 })
    }
    const payer = payerFrom(req)
    let entry: WaitlistEntry | null = null
    if (purchase.priority.active) {
      entry = priorityEntry(purchase.priority, payer)
      if (!entry) {
        // A 4xx here means x402 never settles: the payment is not taken.
        return NextResponse.json(
          {
            error: {
              code: 'waitlist_priority',
              message: `Until ${purchase.priority.until}, only wallets on cycle ${playlist.cycle}'s waitlist can buy. You were not charged.`,
            },
            payer,
            open_to_everyone_at: purchase.priority.until,
          },
          { status: 409 },
        )
      }
    }
    const response = await settle(base, playlist, purchase, payer)
    const payload = (await response.clone().json()) as { receipt_id?: string }
    receiptId = payload.receipt_id ?? null
    if (receiptId) await rememberPendingSettlement(resource, receiptId)
    if (receiptId && entry) {
      await setWaitlistClaim(entry.id, receiptId)
      claimed = entry
    }
    return NextResponse.json(payload, { status: response.status })
  }

  const wrapped = withX402(
    handler,
    {
      [ROUTE_PATTERN]: {
        accepts: {
          scheme: 'exact',
          network: purchase.network.chain,
          payTo: address,
          price: assetPrice(purchase.network, purchase.price.amountAtomic),
          maxTimeoutSeconds: 120,
        },
        resource,
        description: `Pitch402 review on "${playlist.name}" (cycle ${playlist.cycle}, slot ${purchase.spot}, ${purchase.network.name})`,
        mimeType: 'application/json',
        unpaidResponseBody: () => ({
          contentType: 'application/json',
          body: quoteBody(base, playlist, purchase, address),
        }),
        // Payment verified but settlement failed: give the spot back rather
        // than holding it against money that never moved.
        settlementFailedResponseBody: (_context, result) => {
          if (receiptId) void releaseSpot(playlist.id, receiptId)
          // Give the waitlist priority back along with the spot.
          if (claimed) void setWaitlistClaim(claimed.id, null)
          return {
            contentType: 'application/json',
            body: {
              error: {
                code: 'settlement_failed',
                message: 'Payment did not settle. The review slot was released and you were not charged.',
                reason: result.errorReason ?? null,
              },
              ...quoteBody(base, playlist, purchase, address),
            },
          }
        },
      },
    },
    resourceServer,
    undefined,
    undefined,
    false,
  )

  // The body was already consumed above, so hand the wrapper a fresh request.
  const replay = new NextRequest(req.url, { method: 'POST', headers: req.headers, body: raw })
  return wrapped(replay)
}

/** Take the spot and build the receipt, once a payment has been verified. */
async function settle(base: string, playlist: Playlist, purchase: Purchase, payer: string | null): Promise<Response> {
  let receipt: Receipt
  try {
    receipt = await sellSpot(playlist, {
      spot: purchase.spot,
      amountAtomic: purchase.price.amountAtomic,
      amount: purchase.price.amount,
      term: purchase.term,
      trackUri: purchase.trackUri,
      buyer: purchase.buyer,
      network: purchase.network.id,
      paymentMethod: 'x402',
      paymentReference: null,
      // Refunds go to the wallet that signed the payment. The settlement hook
      // confirms it from the facilitator's answer.
      payer,
      curatorWallet: curatorWalletFor(playlist),
      deadline: reviewDeadline(),
      aiUsage: purchase.aiUsage,
    })
  } catch (err) {
    if (err instanceof SpotTakenError) {
      return takenResponse(base, playlist, purchase.spot, purchase.term)
    }
    if (err instanceof CycleChangedError) {
      return error(409, 'cycle_changed', 'A new cycle opened while this purchase was in flight. You were not charged.', {
        hint: 'Quote again: GET the quote_url for the new cycle.',
        quote_url: `${base}/api/v1/playlists/${playlist.id}/quote?spot=${purchase.spot}&term=${purchase.term}`,
      })
    }
    throw err
  }

  // The slot is held for review. Nothing is written to Spotify unless the
  // curator accepts; the escrow is opened once x402 settles, right after this
  // handler returns.
  return json(
    {
      ...serializeSubmission(base, receipt, playlist, purchase.track, await feeFor(receipt)),
      next_free_spot: nextFreeSpot(playlist),
      note: 'Escrow opens as soon as the payment settles, within this request. GET submission_url for the onchain transactions.',
    },
    { status: 201, headers: { location: `${base}/api/v1/submissions/${receipt.id}` } },
  )
}

/** The wallet that signed the x402 payment, read from the verified payment header. */
function payerFrom(req: NextRequest): string | null {
  const header = req.headers.get('payment-signature') ?? req.headers.get('x-payment')
  if (!header) return null
  try {
    const payload = decodePaymentSignatureHeader(header) as { payload?: { authorization?: { from?: unknown } } }
    const from = payload.payload?.authorization?.from
    return typeof from === 'string' && /^0x[0-9a-fA-F]{40}$/.test(from) ? from : null
  } catch {
    return null
  }
}

function parseBody(raw: string): Record<string, unknown> | null {
  if (!raw.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function takenResponse(base: string, playlist: Playlist, spot: number, term: Term): Response {
  const next = nextFreeSpot(playlist)
  return json(
    {
      error: { code: 'spot_taken', message: `review slot ${spot} is already taken` },
      playlist_id: playlist.id,
      cycle: playlist.cycle,
      spot,
      available: false,
      next_free_spot: next,
      next_price: next ? serializePrice(priceFor(playlist.pricing)) : null,
      next_action: next
        ? {
            method: 'POST',
            url: `${base}/api/v1/playlists/${playlist.id}/spots/${next}`,
            quote_url: `${base}/api/v1/playlists/${playlist.id}/quote?spot=${next}&term=${term}`,
          }
        : null,
    },
    { status: 409 },
  )
}

/** Quote details attached to the 402 body alongside x402's own requirements. */
function quoteBody(base: string, playlist: Playlist, purchase: Purchase, address: string) {
  return {
    playlist_id: playlist.id,
    playlist_name: playlist.name,
    cycle: playlist.cycle,
    cycle_ends_at: cycleEnd(playlist),
    spot: purchase.spot,
    term: purchase.term,
    price: serializePrice(purchase.price),
    buyable_by: purchase.priority.active
      ? {
          who: 'waitlisted_wallets',
          until: purchase.priority.until,
          note: 'Pay from the wallet you joined the waitlist with. A payment from any other wallet is refused before it settles.',
        }
      : { who: 'anyone' },
    payment: {
      protocol: 'x402',
      selected_network: purchase.network.id,
      settlement: purchase.network.settlement,
      pay_to: address,
      // Both chains, priced identically in USDC units. Choose with
      // ?network=<id> or a "network" field in the body.
      accepts: acceptsList(purchase.price, address),
    },
    track: purchase.track ? serializeTrack(purchase.track) : null,
    quote_url: `${base}/api/v1/playlists/${playlist.id}/quote?spot=${purchase.spot}&term=${purchase.term}&network=${purchase.network.id}`,
    ai_usage: purchase.aiUsage,
    review: {
      model: 'pay_for_review',
      deadline_hours: REVIEW_WINDOW_HOURS,
      note: 'You pay for a review, not a placement. USDC is held in escrow. The curator is paid when they decide, accept or decline, with written feedback; accepting adds the track to their playlist. No decision within the deadline, or the curator passing, refunds the paying wallet in full.',
    },
    note: 'Price is snapshotted at payment. A paid review is never repriced.',
  }
}

/** 402 for when PITCH402_PAY_TO is unset: x402 cannot quote without a payee. */
function unconfiguredPaymentResponse(base: string, playlist: Playlist, purchase: Purchase): Response {
  return json(
    {
      x402Version: 2,
      error: 'payment_unavailable',
      message: 'This server has no payout address configured, so it cannot accept x402 payments yet.',
      hint: 'Set PITCH402_PAY_TO to an EVM address and restart. The same address works on both testnets.',
      ...quoteBody(base, playlist, purchase, '0x0000000000000000000000000000000000000000'),
    },
    { status: 402 },
  )
}

/**
 * 402 for a network we advertise but cannot settle on. The spot is still for
 * sale — just not payable here yet — so the response names what will work
 * rather than issuing requirements no facilitator would honour.
 */
function settlementUnavailableResponse(base: string, playlist: Playlist, purchase: Purchase): Response {
  return json(
    {
      x402Version: 2,
      error: 'settlement_unavailable_on_network',
      message: `${purchase.network.name} is advertised for network coverage, but no x402 facilitator is confirmed for ${purchase.network.chain}, so a payment here cannot be settled yet.`,
      hint: 'Buy on base-sepolia for a real x402 payment.',
      ...quoteBody(base, playlist, purchase, payTo() ?? '0x0000000000000000000000000000000000000000'),
    },
    { status: 402 },
  )
}
