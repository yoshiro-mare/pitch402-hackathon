import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { authenticate, canManage, notYourPlaylist, unauthorized } from '@/lib/curator'
import { ReviewError, acceptSubmission, loadSubmission, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'
import { readJsonBody } from '@/lib/body'

export const dynamic = 'force-dynamic'

/**
 * The curator accepts, with a short note to the artist (body: { "note": "...",
 * "fit_rating": 1-5 optional }). The curator is paid for the review onchain,
 * the note's hash is recorded with the payment, and the track is added to the
 * curator's Spotify playlist. Calling accept again on an accepted submission
 * whose Spotify write failed retries the write, with no second payment.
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
  if (body === null) return error(400, 'invalid_body', 'body must be a JSON object, e.g. {"note":"Love the hook, adding it."}')
  try {
    const result = await acceptSubmission(playlist, receipt, body)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist, null, await feeFor(receipt)) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
