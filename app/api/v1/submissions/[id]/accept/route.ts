import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { isCurator } from '@/lib/curator'
import { ReviewError, acceptSubmission, loadSubmission, serializeSubmission } from '@/lib/review'

export const dynamic = 'force-dynamic'

/**
 * The curator accepts. Pitch402 adds the track to their Spotify playlist, reads
 * the playlist back, and releases the escrow to the curator once it is there.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isCurator(req)) {
    return error(401, 'curator_auth_required', 'Only the curator can do this.', {
      hint: 'Send Authorization: Bearer <curator token>.',
    })
  }
  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)
  const { receipt, playlist } = loaded
  try {
    const result = await acceptSubmission(playlist, receipt)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
