import { type NextRequest } from 'next/server'
import { getAddress, isAddress } from 'viem'
import { DEFAULT_TERM, WAITLIST_MAX, WAITLIST_PRIORITY_HOURS, isPurchasableTerm } from '@/config/pitch402.config'
import { baseUrl, error, json } from '@/lib/http'
import { cycleEnd, priorityFor } from '@/lib/cycle'
import { WaitlistFullError, getPlaylist, joinWaitlist, listWaitlist, nextFreeSpot, type Playlist, type WaitlistEntry } from '@/lib/store'
import { normalizeTrackUri } from '@/lib/track'

export const dynamic = 'force-dynamic'

/**
 * The next-cycle waitlist of a full playlist.
 *
 * Joining is free and takes a wallet and a track. When the next cycle opens,
 * waitlisted wallets have WAITLIST_PRIORITY_HOURS to buy any free spot before
 * anyone else, paying through the normal x402 flow from that same wallet. No
 * money is held for a place in line, so there is nothing to refund.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const playlist = await getPlaylist(id)
  if (!playlist) return error(404, 'playlist_not_found', `no playlist with id "${id}"`)
  const base = baseUrl(req)

  if (playlist.status !== 'full') {
    const next = nextFreeSpot(playlist)
    return error(409, 'cycle_open', `cycle ${playlist.cycle} still has free review slots; buy a review instead`, {
      next_free_spot: next,
      next_action: next
        ? { method: 'GET', url: `${base}/api/v1/playlists/${playlist.id}/quote?next=1` }
        : null,
      note: 'The waitlist opens when every review slot in the current cycle is taken.',
    })
  }

  let body: Record<string, unknown>
  try {
    const parsed: unknown = await req.json()
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error()
    body = parsed as Record<string, unknown>
  } catch {
    return error(400, 'invalid_body', 'Send a JSON object: { "wallet", "track_uri", "term"?, "contact"? }')
  }

  if (typeof body.wallet !== 'string' || !isAddress(body.wallet.trim(), { strict: false })) {
    return error(400, 'invalid_wallet', 'wallet must be the 0x address you will pay from', { got: body.wallet ?? null })
  }
  const wallet = getAddress(body.wallet.trim()).toLowerCase()

  const trackUri = normalizeTrackUri(body.track_uri)
  if (!trackUri) {
    return error(400, 'invalid_track_uri', 'track_uri must be a Spotify track URI, URL, or 22-character track id', {
      got: body.track_uri ?? null,
    })
  }

  const term = body.term === undefined ? DEFAULT_TERM : body.term
  if (typeof term !== 'string' || !isPurchasableTerm(term)) {
    return error(400, 'term_not_offered', 'Only "cycle" is sold. A review buys a decision, not time on the playlist.', { got: term })
  }

  let contact: string | null = null
  if (body.contact !== undefined && body.contact !== null) {
    if (typeof body.contact !== 'string' || body.contact.trim().length > 200) {
      return error(400, 'invalid_contact', 'contact must be a string of at most 200 characters')
    }
    contact = body.contact.trim() || null
  }

  let result
  try {
    result = await joinWaitlist({ playlistId: playlist.id, cycle: playlist.cycle + 1, wallet, trackUri, term, contact })
  } catch (err) {
    if (err instanceof WaitlistFullError) {
      return error(409, 'waitlist_full', `the waitlist for cycle ${playlist.cycle + 1} already has ${WAITLIST_MAX} entries`)
    }
    throw err
  }

  const entries = await listWaitlist(playlist.id, playlist.cycle + 1)
  return json(
    {
      ...publicEntry(result.entry, entries),
      joined: result.created,
      ...(result.created ? {} : { note: 'This wallet was already on the waitlist; the original entry is unchanged.' }),
      ...windowFor(playlist),
      check_url: `${base}/api/v1/playlists/${playlist.id}/waitlist?wallet=${wallet}`,
    },
    { status: result.created ? 201 : 200 },
  )
}

/**
 * Waitlist counts, and with ?wallet=0x... that wallet's own entry: its place
 * in line and whether its priority window is open now. Contact details are
 * never served here.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const playlist = await getPlaylist(id)
  if (!playlist) return error(404, 'playlist_not_found', `no playlist with id "${id}"`)
  const base = baseUrl(req)

  const [next, priority] = await Promise.all([listWaitlist(playlist.id, playlist.cycle + 1), priorityFor(playlist)])
  const current = await listWaitlist(playlist.id, playlist.cycle)

  const walletParam = req.nextUrl.searchParams.get('wallet')
  let mine: Record<string, unknown> | null = null
  if (walletParam !== null) {
    if (!isAddress(walletParam.trim(), { strict: false })) {
      return error(400, 'invalid_wallet', 'wallet must be a 0x address', { got: walletParam })
    }
    const wallet = walletParam.trim().toLowerCase()
    const nowEntry = current.find((e) => e.wallet === wallet)
    const nextEntry = next.find((e) => e.wallet === wallet)
    mine = {
      this_cycle: nowEntry
        ? {
            ...publicEntry(nowEntry, current),
            can_buy_now: nowEntry.status === 'waiting' && priority.active,
            priority_until: priority.until,
            buy: nowEntry.status === 'waiting'
              ? { method: 'GET', url: `${base}/api/v1/playlists/${playlist.id}/quote?next=1&term=${nowEntry.term}` }
              : null,
          }
        : null,
      next_cycle: nextEntry ? { ...publicEntry(nextEntry, next), ...windowFor(playlist) } : null,
    }
  }

  return json({
    playlist_id: playlist.id,
    cycle: playlist.cycle,
    status: playlist.status,
    this_cycle: {
      cycle: playlist.cycle,
      entries: current.length,
      still_waiting: priority.waiting.length,
      priority_until: priority.until,
      priority_active: priority.active,
    },
    next_cycle: {
      cycle: playlist.cycle + 1,
      opens_at: cycleEnd(playlist),
      entries: next.length,
      max_entries: WAITLIST_MAX,
      join:
        playlist.status === 'full'
          ? { method: 'POST', url: `${base}/api/v1/playlists/${playlist.id}/waitlist` }
          : null,
    },
    wallet: mine,
    note: `Joining is free. When a cycle opens, its waitlisted wallets have ${WAITLIST_PRIORITY_HOURS} hours to buy one review each, paying through x402 from the waitlisted wallet. After that anyone can buy.`,
  })
}

function publicEntry(entry: WaitlistEntry, all: WaitlistEntry[]) {
  return {
    waitlist_id: entry.id,
    playlist_id: entry.playlistId,
    cycle: entry.cycle,
    wallet: entry.wallet,
    track_uri: entry.trackUri,
    term: entry.term,
    joined_at: entry.createdAt,
    status: entry.status,
    position: all.findIndex((e) => e.id === entry.id) + 1,
    submission_id: entry.receiptId,
  }
}

function windowFor(playlist: Playlist) {
  const opensAt = cycleEnd(playlist)
  return {
    cycle_opens_at: opensAt,
    priority_window: {
      starts_at: opensAt,
      hours: WAITLIST_PRIORITY_HOURS,
      note: 'Pay from this wallet during the window. Nothing is charged to join; a place in line is not a reservation of a particular slot.',
    },
  }
}
