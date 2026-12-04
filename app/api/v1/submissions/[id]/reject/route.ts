import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { isCurator } from '@/lib/curator'
import { ReviewError, rejectSubmission, loadSubmission, serializeSubmission } from '@/lib/review'

export const dynamic = 'force-dynamic'

/**
 * The curator declines. The artist is refunded onchain before this returns.
 * Optional body: { "reason": "..." }, shown to the artist.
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
  let reason: string | null = null
  try {
    const body = (await req.json()) as { reason?: unknown }
    if (typeof body.reason === 'string' && body.reason.trim()) reason = body.reason.trim().slice(0, 280)
  } catch {
    // No body, or not JSON. A reason is optional.
  }
  try {
    const result = await rejectSubmission(playlist, receipt, reason)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
