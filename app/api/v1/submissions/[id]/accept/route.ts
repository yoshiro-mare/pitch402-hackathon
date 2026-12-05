import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { authenticate, canManage, notYourPlaylist, unauthorized } from '@/lib/curator'
import { ReviewError, acceptSubmission, loadSubmission, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'

export const dynamic = 'force-dynamic'

/**
 * The curator accepts. Pitch402 adds the track to their Spotify playlist, reads
 * the playlist back, and releases the escrow to the curator once it is there.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticate(req)
  if (!auth) return unauthorized()
  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)
  const { receipt, playlist } = loaded
  if (!canManage(auth, playlist)) return notYourPlaylist(playlist.id)
  try {
    const result = await acceptSubmission(playlist, receipt)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist, null, await feeFor(receipt)) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
