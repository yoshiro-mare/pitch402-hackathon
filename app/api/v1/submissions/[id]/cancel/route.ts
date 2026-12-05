import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { authenticate, canManage, notYourPlaylist, unauthorized } from '@/lib/curator'
import { ReviewError, cancelSubmission, loadSubmission, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'
import { readJsonBody } from '@/lib/body'

export const dynamic = 'force-dynamic'

/**
 * The curator passes without reviewing: not their genre, a conflict of
 * interest, the track is unavailable. The artist is refunded in full onchain
 * and the review slot is freed. Optional body: { "reason": "..." }.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticate(req)
  if (!auth) return unauthorized()
  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)
  const { receipt, playlist } = loaded
  if (!canManage(auth, playlist)) return notYourPlaylist(playlist.id)
  const body = (await readJsonBody(req)) ?? {}
  const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 280) : null
  try {
    const result = await cancelSubmission(playlist, receipt, reason)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist, null, await feeFor(receipt)) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
