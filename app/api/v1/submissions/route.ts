import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { serializeSubmission } from '@/lib/review'
import { lookupTracks } from '@/lib/spotify'
import { feesFor } from '@/lib/fees'
import { getPlaylist, listByPayer, type Playlist } from '@/lib/store'

export const dynamic = 'force-dynamic'

/**
 * Every review a wallet paid for, newest first:
 *   GET /api/v1/submissions?payer=0x…
 *
 * So an artist (or their agent) can come back and follow every track they
 * pitched, not only the one whose receipt is on screen. No sign-in: the payer
 * and the escrow payments are public onchain already, and each submission is
 * public by id. Matched on the wallet that signed the payment.
 */
export async function GET(req: NextRequest) {
  const payer = req.nextUrl.searchParams.get('payer')?.trim() ?? ''
  if (!payer) return error(400, 'payer_required', 'pass ?payer=0x… : the wallet that paid')
  if (!/^0x[0-9a-fA-F]{40}$/.test(payer)) return error(400, 'invalid_payer', 'payer must be a 0x address, 40 hex characters')

  const rows = await listByPayer(payer)
  const playlists = new Map<string, Playlist>()
  for (const id of new Set(rows.map((r) => r.playlistId))) {
    const p = await getPlaylist(id)
    if (p) playlists.set(id, p)
  }
  const known = rows.filter((r) => playlists.has(r.playlistId))
  const [tracks, fees] = await Promise.all([lookupTracks(known.map((r) => r.trackUri)), feesFor(known)])
  const base = baseUrl(req)
  const now = Date.now()
  const submissions = known.map((r) => {
    const out = serializeSubmission(base, r, playlists.get(r.playlistId)!, tracks.get(r.trackUri) ?? null, fees.get(r.id)!)
    // A list does not refund lazily; opening the submission (or the cron) does.
    const overdue = r.status === 'pending_review' && r.deadline && Date.parse(r.deadline) <= now
    return overdue ? { ...out, overdue: true } : out
  })

  return json({
    payer,
    count: submissions.length,
    pending: submissions.filter((s) => s.status === 'pending_review').length,
    submissions,
  })
}
