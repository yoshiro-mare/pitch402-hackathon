import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { authenticate, canManage, notYourPlaylist, unauthorized } from '@/lib/curator'
import { ReviewError, rejectSubmission, loadSubmission, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'

export const dynamic = 'force-dynamic'

/**
 * The curator declines. The artist is refunded onchain before this returns.
 * Optional body: { "reason": "..." }, shown to the artist.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticate(req)
  if (!auth) return unauthorized()
  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)
  const { receipt, playlist } = loaded
  if (!canManage(auth, playlist)) return notYourPlaylist(playlist.id)
  let reason: string | null = null
  try {
    const body = (await req.json()) as { reason?: unknown }
    if (typeof body.reason === 'string' && body.reason.trim()) reason = body.reason.trim().slice(0, 280)
  } catch {
    // No body, or not JSON. A reason is optional.
  }
  try {
    const result = await rejectSubmission(playlist, receipt, reason)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist, null, await feeFor(receipt)) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
