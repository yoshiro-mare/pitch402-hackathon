import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { loadSubmission, serializeSubmission } from '@/lib/review'
import { SpotifyError, getTrack, spotifyConfigured, type SpotifyTrack } from '@/lib/spotify'
import { trackIdFrom } from '@/lib/track'

export const dynamic = 'force-dynamic'

/**
 * A paid review and everything that has happened to it: status, deadline, and
 * the onchain escrow transactions. Reading a submission past its deadline
 * refunds it first, so the answer is never stale.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)

  // Resolved on read rather than stored: a song title is not part of the payment record.
  let track: SpotifyTrack | null = null
  if (spotifyConfigured()) {
    try {
      track = await getTrack(trackIdFrom(loaded.receipt.trackUri))
    } catch (err) {
      if (!(err instanceof SpotifyError)) throw err
    }
  }
  return json(serializeSubmission(baseUrl(req), loaded.receipt, loaded.playlist, track))
}
