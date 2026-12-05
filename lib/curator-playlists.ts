import { getAddress, isAddress } from 'viem'
import { serializePricing } from '@/lib/pricing'
import { cycleEnd } from '@/lib/cycle'
import { listPlaylists, spotsRemaining, type Playlist } from '@/lib/store'
import { serializeAiPolicy, serializeVetting } from '@/lib/listing'

/** Playlists a curator owns. */
export async function curatorPlaylists(curatorId: string): Promise<Playlist[]> {
  return (await listPlaylists()).filter((p) => p.curatorId === curatorId)
}

/** A playlist as its curator sees it: settings and pricing, not the public sales view. */
export function serializeCuratorPlaylist(base: string, p: Playlist) {
  return {
    id: p.id,
    name: p.name,
    cycle: p.cycle,
    cycle_started_at: p.cycleStartedAt,
    cycle_ends_at: cycleEnd(p),
    status: p.status,
    slots_remaining: spotsRemaining(p),
    spots_remaining: spotsRemaining(p),
    payout_wallet: p.curatorWallet,
    // What the curator is paid in. ETH and WETH are swapped from USDC through Uniswap
    // when the decision is paid; if the swap cannot meet its minimum, USDC is paid.
    payout_token: p.payoutToken,
    pricing: serializePricing(p.pricing),
    genres: p.genres,
    ai_policy: serializeAiPolicy(p.aiPolicy),
    vetting: serializeVetting(p),
    spotify: {
      connected: p.spotifyConnectedAt !== null,
      playlist_url: p.spotifyPlaylistUrl,
      followers: p.spotifyFollowers,
      connect_url: `${base}/api/v1/curator/spotify/connect?playlist=${encodeURIComponent(p.id)}`,
    },
    links: {
      public: `${base}/api/v1/playlists/${p.id}`,
      settings: `${base}/api/v1/curator/playlists/${p.id}`,
      submissions: `${base}/api/v1/curator/submissions?playlist=${encodeURIComponent(p.id)}`,
    },
  }
}

/** A checksummed payout wallet, or an error message. */
export function parseWallet(value: unknown): { wallet: string } | { error: string } {
  if (typeof value !== 'string' || !isAddress(value.trim(), { strict: false })) {
    return { error: 'payout_wallet must be a 0x address' }
  }
  const wallet = getAddress(value.trim())
  if (/^0x0{40}$/i.test(wallet)) return { error: 'payout_wallet cannot be the zero address' }
  return { wallet }
}

/** Playlist ids are part of URLs: lowercase letters, digits and dashes. */
export function parsePlaylistId(value: unknown): { id: string } | { error: string } {
  if (typeof value !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/.test(value)) {
    return { error: 'id must be 3-40 characters: lowercase letters, digits and dashes, not starting or ending with a dash' }
  }
  return { id: value }
}

export function parseName(value: unknown): { name: string } | { error: string } {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80) {
    return { error: 'name must be 1-80 characters' }
  }
  return { name: value.trim() }
}
