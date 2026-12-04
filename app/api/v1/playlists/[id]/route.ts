import { type NextRequest } from 'next/server'
import { USDC_DECIMALS } from '@/config/pitch402.config'
import { baseUrl, error, json } from '@/lib/http'
import { activeSold, getPlaylist, nextFreeSpot, publicTerms, spotsRemaining, storageBackend } from '@/lib/store'
import { escrowEnabled } from '@/lib/escrow'
import { ESCROW_ADDRESS, REVIEW_WINDOW_HOURS, WAITLIST_PRIORITY_HOURS } from '@/config/pitch402.config'
import { priceFor } from '@/lib/pricing'
import { networkSummaries } from '@/lib/networks'
import { cycleBlock, cycleEnd } from '@/lib/cycle'
import { trustSummary } from '@/lib/trust'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const playlist = await getPlaylist(id)
  if (!playlist) {
    return error(404, 'playlist_not_found', `no playlist with id "${id}"`)
  }

  const base = baseUrl(req)
  const next = nextFreeSpot(playlist)
  const { tiers, termMultipliers } = publicTerms(playlist.pricing)
  const [cycleInfo, curatorTrust] = await Promise.all([cycleBlock(base, playlist), trustSummary(base, playlist.curatorId)])

  return json({
    id: playlist.id,
    name: playlist.name,
    curator: playlist.curator,
    curator_trust: curatorTrust,
    cycle: playlist.cycle,
    status: playlist.status,
    cycle_info: cycleInfo,
    spots_per_cycle: playlist.spotsPerCycle,
    spots_sold: activeSold(playlist).length,
    spots_remaining: spotsRemaining(playlist),
    next_free_spot: next,
    // Which backend answered. On 'supabase' the one-buyer-per-spot rule is a
    // unique constraint and holds across instances; on 'memory' it only holds
    // inside this process.
    storage: storageBackend(),
    pricing: {
      currency: 'USDC',
      decimals: USDC_DECIMALS,
      tiers,
      term_multipliers: termMultipliers,
      note: 'Price is snapshotted at payment. A paid spot is never repriced.',
    },
    review: {
      model: 'refundable_review',
      window_hours: REVIEW_WINDOW_HOURS,
      escrow: escrowEnabled() ? ESCROW_ADDRESS : null,
      note: `You pay for a review, not a guaranteed placement. USDC is held in escrow; the curator is paid only if they accept and the track is verified on their playlist within ${REVIEW_WINDOW_HOURS} hours. Otherwise you are refunded in full, to the wallet that paid.`,
    },
    payment: {
      protocol: 'x402',
      default_network: 'base-sepolia',
      networks: networkSummaries(),
    },
    spotify: {
      connected: playlist.spotifyPlaylistId !== null,
      playlist_id: playlist.spotifyPlaylistId,
      playlist_name: playlist.spotifyPlaylistName,
      playlist_url: playlist.spotifyPlaylistUrl,
      owner_id: playlist.spotifyOwnerId,
      followers: playlist.spotifyFollowers,
      connected_at: playlist.spotifyConnectedAt,
      items_before_pitch402: playlist.spotifyBaseOffset,
      tracks_placed: playlist.sold.filter((s) => s.placement.status === 'placed').length,
      connect_url:
        playlist.spotifyPlaylistId === null
          ? `${base}/api/v1/curator/spotify/connect?playlist=${playlist.id}`
          : null,
      note: playlist.spotifyPlaylistId
        ? 'Accepted tracks are added to this curator-owned playlist. Not a Spotify editorial playlist. The Spotify Web API reports no plays, saves, or royalties for a playlist, so none are shown.'
        : 'No curator playlist is connected yet, so a review cannot be verified and would be refunded at its deadline.',
    },
    sold: activeSold(playlist).map((s) => ({
      spot: s.spot,
      status: s.status,
      deadline: s.deadline,
      amount: s.amount,
      currency: 'USDC',
      term: s.term,
      bought_in_cycle: s.cycle,
      rolled_over: s.holdsCycle > s.cycle,
      term_ends_at: s.lastCycle === null ? null : cycleEnd(playlist, s.lastCycle),
      removed_early_at: s.removedEarlyAt,
      network: s.network,
      added_at: s.addedAt,
      track_uri: s.trackUri,
      spotify_status: s.placement.status,
      spotify_position: s.placement.position,
      receipt_url: `${base}/api/v1/submissions/${s.receiptId}`,
    })),
    links: {
      self: `${base}/api/v1/playlists/${playlist.id}`,
      quote_next: `${base}/api/v1/playlists/${playlist.id}/quote?next=1`,
      quote_spot: `${base}/api/v1/playlists/${playlist.id}/quote?spot={n}`,
      waitlist: `${base}/api/v1/playlists/${playlist.id}/waitlist`,
      buy_spot: `${base}/api/v1/playlists/${playlist.id}/spots/{n}`,
    },
    next_action: next
      ? {
          method: 'GET',
          url: `${base}/api/v1/playlists/${playlist.id}/quote?next=1`,
          description: 'Quote the next free spot, then POST to the returned buy URL.',
        }
      : {
          method: 'POST',
          url: `${base}/api/v1/playlists/${playlist.id}/waitlist`,
          body: { wallet: '0x<the wallet you will pay from>', track_uri: 'spotify:track:<id>', term: 'cycle' },
          description: `Cycle is full. Join the free waitlist for cycle ${playlist.cycle + 1}, which opens ${cycleInfo.ends_at}. Joining is free; waitlisted wallets get the first ${WAITLIST_PRIORITY_HOURS} hours of the new cycle to buy, through x402.`,
        },
  })
}
