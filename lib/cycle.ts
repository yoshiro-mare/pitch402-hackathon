/**
 * Cycles, terms and the next-cycle waitlist. See docs/CYCLES.md.
 *
 *   cycle N opens ── 30 days ──> cycle N+1 opens
 *     • reviews still in progress and 3m/1y placements whose term covers N+1
 *       roll over, keeping their spot number
 *     • placements whose term ended become `completed`; the daily sweep takes
 *       the track off the curator's playlist
 *     • wallets on N+1's waitlist get WAITLIST_PRIORITY_HOURS to buy first
 *
 * The rules are enforced honestly but without moving money: the escrow is
 * released once, when the placement is verified. If a curator removes a track
 * before its term ends, the daily check records it on the submission
 * (`removed_early_at`) as a public mark against the curator.
 */
import { TERM_CYCLES, cycleLengthMs, waitlistPriorityMs, type Term } from '@/config/pitch402.config'
import { unplaceTrack } from '@/lib/placement'
import { SpotifyError, getConnection, playlistTrackUris } from '@/lib/spotify'
import {
  getPlaylist,
  listPlaylists,
  listTermWork,
  listWaitlist,
  setPlacement,
  updateSubmission,
  type Playlist,
  type Receipt,
  type SubmissionPatch,
  type WaitlistEntry,
} from '@/lib/store'

export function termCycles(term: Term): number {
  return TERM_CYCLES[term]
}

/** When a given cycle of this playlist ends. Cycles are back to back, so it is plain arithmetic. */
export function cycleEnd(playlist: Playlist, cycle: number = playlist.cycle): string {
  const start = Date.parse(playlist.cycleStartedAt)
  return new Date(start + (cycle - playlist.cycle + 1) * cycleLengthMs()).toISOString()
}

/** The last cycle a term would cover if the track were placed in the current cycle. */
export function lastCycleIfPlacedNow(playlist: Playlist, term: Term): number {
  return playlist.cycle + termCycles(term) - 1
}

// --- waitlist priority -----------------------------------------------------------

export type Priority = {
  /** true while waitlisted wallets are the only ones allowed to buy */
  active: boolean
  until: string
  /** this cycle's entries that have not bought yet */
  waiting: WaitlistEntry[]
}

/**
 * The first WAITLIST_PRIORITY_HOURS of a cycle belong to its waitlist. When
 * nobody joined, or everyone on it has bought, there is no window.
 */
export async function priorityFor(playlist: Playlist, now = Date.now()): Promise<Priority> {
  const until = new Date(Date.parse(playlist.cycleStartedAt) + waitlistPriorityMs()).toISOString()
  const waiting = (await listWaitlist(playlist.id, playlist.cycle)).filter((e) => e.status === 'waiting')
  return { active: now < Date.parse(until) && waiting.length > 0, until, waiting }
}

/** The waitlist entry that lets this wallet buy during the window, if any. */
export function priorityEntry(priority: Priority, wallet: string | null): WaitlistEntry | null {
  if (!wallet) return null
  const lower = wallet.toLowerCase()
  return priority.waiting.find((e) => e.wallet === lower) ?? null
}

// --- serialization -----------------------------------------------------------------

/** The cycle block every playlist and quote response carries. */
export function serializeCycle(base: string, playlist: Playlist, priority: Priority, nextWaitlistCount: number) {
  const full = playlist.status === 'full'
  return {
    number: playlist.cycle,
    started_at: playlist.cycleStartedAt,
    ends_at: cycleEnd(playlist),
    length_days: Math.round((cycleLengthMs() / 86_400_000) * 1000) / 1000,
    buying:
      playlist.status !== 'open' ? playlist.status : priority.active ? 'waitlist_priority' : 'open',
    priority_window: priority.active
      ? {
          until: priority.until,
          waitlisted_wallets: priority.waiting.length,
          note: 'Until this time, only wallets on this cycle’s waitlist can buy. Each may buy one spot.',
        }
      : null,
    next_cycle_waitlist: {
      cycle: playlist.cycle + 1,
      opens_at: cycleEnd(playlist),
      entries: nextWaitlistCount,
      join: full ? { method: 'POST', url: `${base}/api/v1/playlists/${playlist.id}/waitlist` } : null,
      note: full
        ? 'This cycle is full. Joining the next cycle’s waitlist is free; you pay through x402 when it opens.'
        : 'The waitlist opens when every spot in this cycle is taken.',
    },
    terms: Object.fromEntries(
      (Object.keys(TERM_CYCLES) as Term[]).map((term) => [
        term,
        { cycles: termCycles(term), ends_at_if_placed_now: cycleEnd(playlist, lastCycleIfPlacedNow(playlist, term)) },
      ]),
    ),
    note: 'Each cycle is a fixed length. A placement runs until the end of the last cycle its term covers, so buying late in a cycle gets less time in it. 3m and 1y placements keep their spot number in the cycles that follow.',
  }
}

/** Where a submission stands against its paid term. */
export function serializeTerm(receipt: Receipt, playlist: Playlist) {
  const cycles = termCycles(receipt.term)
  const lastCycle = receipt.lastCycle
  let status: 'not_started' | 'active' | 'removed_early' | 'completed' | 'not_applicable'
  if (receipt.status === 'completed') status = receipt.removedEarlyAt ? 'removed_early' : 'completed'
  else if (receipt.status === 'placed' || receipt.status === 'legacy') status = receipt.removedEarlyAt ? 'removed_early' : 'active'
  else if (receipt.status === 'pending_review' || receipt.status === 'accepted') status = 'not_started'
  else status = 'not_applicable'
  return {
    term: receipt.term,
    cycles,
    status,
    first_cycle: lastCycle === null ? null : lastCycle - cycles + 1,
    last_cycle: lastCycle,
    holds_cycle: receipt.holdsCycle,
    ends_at: lastCycle === null ? null : cycleEnd(playlist, lastCycle),
    last_checked_at: receipt.termCheckedAt,
    on_playlist_at_last_check: receipt.termPresent,
    removed_early_at: receipt.removedEarlyAt,
    note:
      status === 'removed_early'
        ? 'A term check found this track missing from the curator’s playlist before its term ended. The escrow had already been released; this is recorded as a public mark against the curator.'
        : status === 'active'
          ? 'Checked daily against the curator’s Spotify playlist until the term ends. Pitch402 then takes the track off.'
          : status === 'not_started'
            ? 'The term starts in the cycle the placement is verified in.'
            : status === 'completed'
              ? 'The paid term ended.'
              : 'No placement, so no term.',
  }
}

/** Look up what serializeCycle needs and build it. */
export async function cycleBlock(base: string, playlist: Playlist, priority?: Priority) {
  const [p, next] = await Promise.all([
    priority ?? priorityFor(playlist),
    listWaitlist(playlist.id, playlist.cycle + 1),
  ])
  return serializeCycle(base, playlist, p, next.length)
}

// --- term checks -------------------------------------------------------------------

async function apply(receipt: Receipt, patch: SubmissionPatch): Promise<void> {
  await updateSubmission(receipt.playlistId, receipt.id, patch)
  Object.assign(receipt, patch)
}

/** Record what a read of the curator's playlist says about one live placement. */
async function recordCheck(receipt: Receipt, present: boolean, now: string): Promise<boolean> {
  const firstMiss = !present && !receipt.removedEarlyAt
  await apply(receipt, {
    termCheckedAt: now,
    termPresent: present,
    ...(firstMiss ? { removedEarlyAt: now } : {}),
  })
  return firstMiss
}

/**
 * Check one placed submission now. Anyone may ask, through POST verify on a
 * placed submission: the answer comes from Spotify, not from the caller.
 */
export async function checkTerm(playlist: Playlist, receipt: Receipt): Promise<{ checked: boolean; reason?: string }> {
  if (receipt.status !== 'placed') return { checked: false, reason: `submission is ${receipt.status}` }
  const connection = playlist.spotifyPlaylistId ? await getConnection(playlist.id) : null
  if (!connection || !playlist.spotifyPlaylistId) {
    return { checked: false, reason: 'The curator’s Spotify connection is missing, so the playlist cannot be read.' }
  }
  const uris = await playlistTrackUris(connection, playlist.spotifyPlaylistId)
  await recordCheck(receipt, uris.has(receipt.trackUri), new Date().toISOString())
  return { checked: true }
}

/**
 * The daily sweep, run by the cron route.
 *
 * 1. Read every playlist, which moves each one to its current cycle.
 * 2. For each playlist with a Spotify connection, read its tracks once.
 * 3. Live placements: record whether the track is still there.
 * 4. Finished placements still on Spotify: take them off, unless another live
 *    submission on the same playlist placed the same track.
 */
export async function sweepTerms() {
  const summary = {
    playlists_read: 0,
    checked: 0,
    missing: 0,
    newly_removed_early: 0,
    term_ended_removed: 0,
    skipped_not_connected: 0,
    errors: [] as { id: string; error: string }[],
  }
  await listPlaylists()
  const byPlaylist = new Map<string, Receipt[]>()
  for (const receipt of await listTermWork()) {
    const list = byPlaylist.get(receipt.playlistId) ?? []
    list.push(receipt)
    byPlaylist.set(receipt.playlistId, list)
  }

  const now = new Date().toISOString()
  for (const [playlistId, receipts] of byPlaylist) {
    try {
      const playlist = await getPlaylist(playlistId)
      if (!playlist) continue
      const connection = playlist.spotifyPlaylistId ? await getConnection(playlist.id) : null
      if (!connection || !playlist.spotifyPlaylistId) {
        summary.skipped_not_connected += receipts.length
        continue
      }
      const uris = await playlistTrackUris(connection, playlist.spotifyPlaylistId)
      summary.playlists_read += 1
      const liveUris = new Set(
        playlist.sold.filter((s) => s.status === 'placed' || s.status === 'legacy').map((s) => s.trackUri),
      )

      for (const receipt of receipts) {
        try {
          if (receipt.status === 'placed') {
            const present = uris.has(receipt.trackUri)
            summary.checked += 1
            if (!present) summary.missing += 1
            if (await recordCheck(receipt, present, now)) summary.newly_removed_early += 1
          } else if (receipt.status === 'completed') {
            let reason = 'term ended; removed from the playlist by Pitch402'
            if (liveUris.has(receipt.trackUri)) {
              reason = 'term ended; left on the playlist because a live submission placed the same track'
            } else if (!uris.has(receipt.trackUri)) {
              reason = 'term ended; the track was already off the playlist'
            } else if (!(await unplaceTrack(playlist, receipt.trackUri))) {
              continue // try again tomorrow
            } else {
              summary.term_ended_removed += 1
            }
            await setPlacement(playlist.id, receipt.id, { ...receipt.placement, status: 'removed', reason })
          }
        } catch (err) {
          summary.errors.push({ id: receipt.id, error: describe(err) })
        }
      }
    } catch (err) {
      summary.errors.push({ id: playlistId, error: describe(err) })
    }
  }
  return summary
}

function describe(err: unknown): string {
  if (err instanceof SpotifyError) return err.detail ? `${err.message}: ${err.detail}` : err.message
  return err instanceof Error ? err.message : String(err)
}
