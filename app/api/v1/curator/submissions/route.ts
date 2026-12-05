import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { requireCurator } from '@/lib/curator'
import { curatorPlaylists } from '@/lib/curator-playlists'
import { serializeSubmission } from '@/lib/review'
import { lookupTracks } from '@/lib/spotify'
import { feesFor } from '@/lib/fees'
import { SUBMISSION_STATUSES, listSubmissions, type SubmissionStatus } from '@/lib/store'

export const dynamic = 'force-dynamic'

const STATUSES: SubmissionStatus[] = SUBMISSION_STATUSES

/**
 * The curator's review queue across their playlists, newest first.
 *   ?status=pending_review   only one state
 *   ?playlist=<id>           only one playlist
 * Each item carries accept and reject URLs and its deadline.
 */
export async function GET(req: NextRequest) {
  const r = await requireCurator(req)
  if ('response' in r) return r.response
  const params = req.nextUrl.searchParams
  const status = params.get('status')
  if (status && !STATUSES.includes(status as SubmissionStatus)) {
    return error(400, 'invalid_status', `status must be one of ${STATUSES.join(', ')}`)
  }
  let playlists = await curatorPlaylists(r.auth.curator.id)
  const only = params.get('playlist')
  if (only) playlists = playlists.filter((p) => p.id === only)

  const byId = new Map(playlists.map((p) => [p.id, p]))
  const base = baseUrl(req)
  const now = Date.now()
  const rows = (await listSubmissions([...byId.keys()])).filter((s) => !status || s.status === status)
  // Song title and artists, so the queue reads as music rather than spotify:track ids.
  // Song titles from Spotify, and each review's fee as fixed onchain.
  const [tracks, fees] = await Promise.all([lookupTracks(rows.map((s) => s.trackUri)), feesFor(rows)])
  const submissions = rows
    .map((s) => {
      const out = serializeSubmission(base, s, byId.get(s.playlistId)!, tracks.get(s.trackUri) ?? null, fees.get(s.id)!)
      // The list view does not refund lazily; flag what the next read or the cron will expire.
      const overdue = s.status === 'pending_review' && s.deadline && Date.parse(s.deadline) <= now
      return overdue ? { ...out, overdue: true } : out
    })

  return json({
    count: submissions.length,
    pending: submissions.filter((s) => s.status === 'pending_review').length,
    // Accepted tracks the daily check found gone from the playlist (and v2 early removals).
    removed_from_playlist: rows.filter((s) => s.removedEarlyAt !== null).length,
    submissions,
  })
}
