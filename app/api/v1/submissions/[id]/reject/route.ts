import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { authenticate, canManage, notYourPlaylist, unauthorized } from '@/lib/curator'
import { ReviewError, rejectSubmission, loadSubmission, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'
import { readJsonBody } from '@/lib/body'

export const dynamic = 'force-dynamic'

/**
 * The curator declines, with written feedback and a fit rating (body:
 * { "feedback": "at least 20 words", "fit_rating": 1-5 }). The curator is paid
 * for the review, like an accept, and the feedback's hash is recorded onchain
 * with the payment. To pass without reviewing, use /cancel, which refunds.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticate(req)
  if (!auth) return unauthorized()
  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)
  const { receipt, playlist } = loaded
  if (!canManage(auth, playlist)) return notYourPlaylist(playlist.id)
  const body = await readJsonBody(req)
  if (body === null) return error(400, 'invalid_body', 'body must be a JSON object: {"feedback":"…","fit_rating":3}')
  try {
    const result = await rejectSubmission(playlist, receipt, body)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist, null, await feeFor(receipt)) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
