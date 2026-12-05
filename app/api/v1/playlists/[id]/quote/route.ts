import { type NextRequest } from 'next/server'
import { DEFAULT_TERM, FEEDBACK_RULES, REVIEW_WINDOW_HOURS, isPurchasableTerm, networkFor } from '@/config/pitch402.config'
import { baseUrl, error, json } from '@/lib/http'
import { getPlaylist, isTaken, nextFreeSpot, spotsRemaining } from '@/lib/store'
import { acceptsList, resolveNetwork } from '@/lib/networks'
import { priceFor, serializePrice } from '@/lib/pricing'
import { currentFee, payoutSplit } from '@/lib/fees'
import { serializeAiPolicy, serializeVetting } from '@/lib/listing'
import { payTo } from '@/lib/x402'
import { normalizeTrackUri, trackIdFrom } from '@/lib/track'
import { SpotifyError, getTrack, serializeTrack } from '@/lib/spotify'
import { cycleBlock, cycleEnd } from '@/lib/cycle'
import { trustSummary } from '@/lib/trust'
import { PAY_WITH_TOKENS } from '@/config/pitch402.config'
import { UniswapError, fundingPlan, isPayWith, uniswapConfigured } from '@/lib/uniswap'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const playlist = await getPlaylist(id)
  if (!playlist) {
    return error(404, 'playlist_not_found', `no playlist with id "${id}"`)
  }

  const base = baseUrl(req)
  const search = req.nextUrl.searchParams

  const termParam = search.get('term') ?? DEFAULT_TERM
  if (!isPurchasableTerm(termParam)) {
    return error(400, 'term_not_offered', 'Only "cycle" is sold. A review buys a decision, not time on the playlist.', {
      got: termParam,
    })
  }

  const resolved = resolveNetwork(search.get('network'), undefined)
  if ('error' in resolved) {
    return error(400, 'invalid_network', 'network must be one of base-sepolia, hsk-testnet', {
      got: resolved.got,
    })
  }
  const network = networkFor(resolved.network)

  // Optional: the buyer holds ETH, not USDC. ?pay_with=ETH&payer=0x... adds a
  // ready Uniswap swap that puts the exact missing USDC in the payer's wallet.
  const payWithParam = search.get('pay_with')
  const payerParam = search.get('payer')
  const payWith = payWithParam === null || payWithParam.toUpperCase() === 'USDC' ? null : payWithParam.toUpperCase()
  if (payWith !== null) {
    if (!isPayWith(payWith)) {
      return error(400, 'pay_with_unsupported', `pay_with must be one of USDC, ${Object.keys(PAY_WITH_TOKENS).join(', ')}`, {
        got: payWithParam,
      })
    }
    if (!payerParam || !/^0x[0-9a-fA-F]{40}$/.test(payerParam)) {
      return error(400, 'payer_required', 'pay_with needs payer: the wallet that will swap and then pay the 402.', {
        got: payerParam,
        example: '?next=1&pay_with=ETH&payer=0x<your wallet>',
      })
    }
  }

  // Every slot costs the same, so the useful quote is the next free one.
  // ?spot=N still works for clients that name a slot.
  const spotParam = search.get('spot')
  const tierParam = search.get('tier')

  let spot: number
  if (tierParam !== null) {
    return error(400, 'tiers_removed', 'Price tiers were removed in v3: every review on a playlist costs the same, whatever the slot.', {
      got: tierParam,
      hint: 'Use ?next=1, or no parameter at all.',
    })
  } else if (spotParam !== null) {
    if (!/^\d+$/.test(spotParam)) {
      return error(400, 'invalid_spot', 'the slot number must be a whole number', { got: spotParam })
    }
    spot = Number(spotParam)
    if (spot < 1 || spot > playlist.spotsPerCycle) {
      return error(400, 'invalid_spot', `the slot number must be between 1 and ${playlist.spotsPerCycle}`, { got: spot })
    }
  } else {
    const next = nextFreeSpot(playlist)
    if (next === null) {
      return json(
        {
          playlist_id: playlist.id,
          cycle: playlist.cycle,
          available: false,
          reason: 'cycle_full',
          cycle_info: await cycleBlock(base, playlist),
          next_action: {
            method: 'POST',
            url: `${base}/api/v1/playlists/${playlist.id}/waitlist`,
            body: { wallet: '0x<the wallet you will pay from>', track_uri: 'spotify:track:<id>', term: termParam },
          },
          message: `Every review slot in this cycle is taken. Join the free waitlist for cycle ${playlist.cycle + 1}, which opens ${cycleEnd(playlist)}.`,
        },
        { status: 409 },
      )
    }
    spot = next
  }

  const taken = isTaken(playlist, spot)
  const price = priceFor(playlist.pricing)
  const buyUrl = `${base}/api/v1/playlists/${playlist.id}/spots/${spot}`

  if (taken) {
    const next = nextFreeSpot(playlist)
    return json(
      {
        playlist_id: playlist.id,
        cycle: playlist.cycle,
        spot,
        available: false,
        reason: 'spot_taken',
        next_free_spot: next,
        next_price: next ? serializePrice(price) : null,
        next_action: next
          ? {
              method: 'POST',
              url: `${base}/api/v1/playlists/${playlist.id}/spots/${next}`,
              quote_url: `${base}/api/v1/playlists/${playlist.id}/quote?spot=${next}&term=${termParam}`,
            }
          : null,
      },
      { status: 409 },
    )
  }

  // Optional: quote a spot *for a specific track*, so a buyer or agent can
  // confirm it resolved to the song they meant before paying for it.
  const trackParam = search.get('track_uri')
  let track = null
  let trackError: string | null = null
  if (trackParam !== null) {
    const uri = normalizeTrackUri(trackParam)
    if (!uri) {
      return error(400, 'invalid_track_uri', 'track_uri must be a Spotify track URI, URL, or 22-character track id', {
        got: trackParam,
        example: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
      })
    }
    try {
      const found = await getTrack(trackIdFrom(uri))
      if (found === null) {
        return error(400, 'track_not_found', 'Spotify has no track with that id.', {
          track_uri: uri,
          hint: 'Copy the track link from Spotify: Share > Copy Song Link.',
        })
      }
      track = serializeTrack(found)
    } catch (err) {
      // A quote is still useful without the song title attached.
      if (!(err instanceof SpotifyError)) throw err
      trackError = 'Spotify could not be reached, so the track was not resolved.'
    }
  }

  const [cycleInfo, curatorTrust, fee, funding] = await Promise.all([
    cycleBlock(base, playlist),
    trustSummary(base, playlist.curatorId),
    currentFee(),
    fundingBlock(payWith, payerParam, price.amountAtomic, network.id),
  ])

  return json({
    playlist_id: playlist.id,
    cycle: playlist.cycle,
    cycle_info: cycleInfo,
    spot,
    available: true,
    // The curator's record, right before paying. Full history: curator_trust.profile_url.
    curator_trust: curatorTrust,
    // Who can buy right now. During the waitlist priority window only
    // waitlisted wallets can; a payment from anyone else is refused before it settles.
    buyable_by: cycleInfo.priority_window ? 'waitlisted_wallets' : 'anyone',
    slots_remaining: spotsRemaining(playlist),
    genres: playlist.genres,
    ai_policy: serializeAiPolicy(playlist.aiPolicy),
    vetting: serializeVetting(playlist),
    ...(trackParam !== null ? { track, track_error: trackError } : {}),
    term: termParam,
    price: serializePrice(price),
    review: {
      model: 'pay_for_review',
      deadline_hours: REVIEW_WINDOW_HOURS,
      curator_paid_for: 'a decision, accept or decline, with feedback',
      decline_requires: { feedback_min_words: FEEDBACK_RULES.declineMinWords, fit_rating: '1-5' },
      accept_requires: { note_min_words: FEEDBACK_RULES.acceptMinWords },
      on_accept: 'the track is added to the curator’s own Spotify playlist',
      refunded_in_full_if: ['no decision within the deadline', 'the curator passes without reviewing'],
      payout_on_decision: payoutSplit(price.amountAtomic, fee),
    },
    payment: {
      protocol: 'x402',
      selected_network: network.id,
      settlement: network.settlement,
      pay_to: payTo(),
      // Both chains, priced identically in USDC units. Pick one with
      // ?network=<id> or a "network" field in the buy request body.
      accepts: acceptsList(price, payTo()),
      // Holding ETH instead of USDC? Uniswap swaps it into the exact USDC first.
      funding,
    },
    next_action: {
      method: 'POST',
      url: `${buyUrl}?network=${network.id}&term=${termParam}`,
      body: {
        track_uri: 'spotify:track:<id>',
        network: network.id,
        ai_usage: 'none | assisted | generated',
      },
      description:
        network.settlement === 'live'
          ? 'POST to this URL to buy the review. Without a payment it answers HTTP 402 with x402 payment requirements.'
          : 'POST to this URL to buy the review. This network has no confirmed facilitator, so settlement is unavailable — switch to base-sepolia to pay.',
    },
    note: 'Quote only. The price charged is snapshotted at payment and a paid review is never repriced. You pay for a review, not a placement.',
  })
}

/**
 * The `payment.funding` block. Without pay_with it only says how to ask. With
 * it, a Uniswap quote. A failed quote never fails the review quote: the price
 * and the 402 are unchanged, only the swap is missing.
 */
async function fundingBlock(payWith: string | null, payer: string | null, amountAtomic: string, networkId: string) {
  const howTo = {
    pay_with: ['USDC', ...Object.keys(PAY_WITH_TOKENS)],
    usage: '?pay_with=ETH&payer=0x<wallet> returns a Uniswap swap transaction that delivers the exact USDC this review costs to that wallet.',
    provider: 'uniswap_trading_api, falling back to Uniswap v3 onchain (QuoterV2 + Universal Router)',
  }
  if (payWith === null || !isPayWith(payWith) || !payer) {
    return { requested: false, available: networkId === 'base-sepolia', trading_api: uniswapConfigured(), ...howTo }
  }
  if (networkId !== 'base-sepolia') {
    return { requested: true, available: false, reason: 'network_not_supported', message: 'Uniswap funding is offered on base-sepolia only.' }
  }
  try {
    return { requested: true, available: true, ...(await fundingPlan({ payer: payer as `0x${string}`, amountAtomic, payWith })) }
  } catch (err) {
    if (!(err instanceof UniswapError)) {
      console.error('uniswap funding quote failed', err)
      return { requested: true, available: false, reason: 'uniswap_quote_failed', message: 'Could not read the wallet balance or reach Uniswap.' }
    }
    return { requested: true, available: false, reason: 'uniswap_quote_failed', message: err.message, detail: err.detail }
  }
}
