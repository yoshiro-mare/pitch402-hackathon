import { type NextRequest } from 'next/server'
import { DEFAULT_TERM, isTierId, isValidTerm, networkFor } from '@/config/pitch402.config'
import { baseUrl, error, json } from '@/lib/http'
import { firstFreeSpotInTier, getPlaylist, isTaken, nextFreeSpot, tierRemaining } from '@/lib/store'
import { acceptsList, resolveNetwork } from '@/lib/networks'
import { priceFor, serializePrice, tierForSpot, tierIn } from '@/lib/pricing'
import { payTo } from '@/lib/x402'
import { normalizeTrackUri, trackIdFrom } from '@/lib/track'
import { SpotifyError, getTrack, serializeTrack } from '@/lib/spotify'
import { cycleBlock, cycleEnd, lastCycleIfPlacedNow } from '@/lib/cycle'
import { trustSummary } from '@/lib/trust'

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
  if (!isValidTerm(termParam)) {
    return error(400, 'invalid_term', `term must be one of cycle, 3m, 1y`, { got: termParam })
  }

  const resolved = resolveNetwork(search.get('network'), undefined)
  if ('error' in resolved) {
    return error(400, 'invalid_network', 'network must be one of base-sepolia, hsk-testnet', {
      got: resolved.got,
    })
  }
  const network = networkFor(resolved.network)

  const wantsNext = search.get('next') === '1'
  const spotParam = search.get('spot')
  const tierParam = search.get('tier')
  if (!wantsNext && spotParam === null && tierParam === null) {
    return error(
      400,
      'missing_spot',
      'pass ?spot=N for a specific spot, ?tier=<id> for the first free spot in a price band, or ?next=1 for the next free spot',
    )
  }

  let spot: number
  if (tierParam !== null) {
    // A price band rather than a number: the buyer picks what to pay, and the
    // cheapest unsold position at that price is what gets quoted.
    if (!isTierId(tierParam)) {
      return error(400, 'invalid_tier', 'tier must be one of top, front, mid, shelf', { got: tierParam })
    }
    const tier = tierIn(playlist.pricing, tierParam)!
    const free = firstFreeSpotInTier(playlist, tier)
    if (free === null) {
      return json(
        {
          playlist_id: playlist.id,
          cycle: playlist.cycle,
          available: false,
          reason: 'tier_full',
          tier: { id: tier.id, label: tier.label, from: tier.from, to: tier.to, price: tier.price },
          next_free_spot: nextFreeSpot(playlist),
          next_action: null,
          message: `Every spot in the ${tier.label} tier (${tier.from}-${tier.to}) is sold. Pick another tier.`,
        },
        { status: 409 },
      )
    }
    spot = free
  } else if (spotParam !== null) {
    if (!/^\d+$/.test(spotParam)) {
      return error(400, 'invalid_spot', 'spot must be a whole number', { got: spotParam })
    }
    spot = Number(spotParam)
    if (spot < 1 || spot > playlist.spotsPerCycle) {
      return error(400, 'invalid_spot', `spot must be between 1 and ${playlist.spotsPerCycle}`, { got: spot })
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
          message: `All spots in this cycle are taken. Join the free waitlist for cycle ${playlist.cycle + 1}, which opens ${cycleEnd(playlist)}.`,
        },
        { status: 409 },
      )
    }
    spot = next
  }

  const taken = isTaken(playlist, spot)
  const price = priceFor(spot, termParam, playlist.pricing)
  const tierOfSpot = tierForSpot(playlist.pricing, spot)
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
        next_price: next ? serializePrice(priceFor(next, termParam, playlist.pricing)) : null,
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

  const [cycleInfo, curatorTrust] = await Promise.all([cycleBlock(base, playlist), trustSummary(base, playlist.curatorId)])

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
    tier: {
      id: tierOfSpot.id,
      label: tierOfSpot.label,
      from: tierOfSpot.from,
      to: tierOfSpot.to,
      price: tierOfSpot.price,
      spots_remaining: tierRemaining(playlist, tierOfSpot),
    },
    ...(trackParam !== null ? { track, track_error: trackError } : {}),
    term: termParam,
    // If the curator accepts within this cycle. A placement runs to the end of
    // the last cycle its term covers, whenever in the cycle it starts.
    term_ends_at_if_placed_now: cycleEnd(playlist, lastCycleIfPlacedNow(playlist, termParam)),
    price: {
      currency: price.currency,
      decimals: price.decimals,
      tier_base: price.base,
      multiplier: price.multiplier,
      amount: price.amount,
      amount_atomic: price.amountAtomic,
    },
    payment: {
      protocol: 'x402',
      selected_network: network.id,
      settlement: network.settlement,
      pay_to: payTo(),
      // Both chains, priced identically in USDC units. Pick one with
      // ?network=<id> or a "network" field in the buy request body.
      accepts: acceptsList(price, payTo()),
    },
    next_action: {
      method: 'POST',
      url: `${buyUrl}?network=${network.id}&term=${termParam}`,
      body: {
        track_uri: 'spotify:track:<id>',
        term: termParam,
        network: network.id,
      },
      description:
        network.settlement === 'live'
          ? 'POST to this URL to buy the spot. Without a payment it answers HTTP 402 with x402 payment requirements.'
          : 'POST to this URL to buy the spot. This network has no confirmed facilitator, so settlement is unavailable — switch to base-sepolia to pay.',
    },
    note: 'Quote only. The price charged is snapshotted at payment and a paid spot is never repriced.',
  })
}
