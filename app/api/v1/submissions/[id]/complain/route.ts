import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { ReviewError, fileComplaint, loadSubmission, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'
import { readJsonBody } from '@/lib/body'

export const dynamic = 'force-dynamic'

/**
 * The paying wallet reports a review that was not done properly, once, within
 * 7 days of the decision. No login: the body carries a signature of the
 * complaint message from the wallet that paid.
 *   { "reason": "copy_paste", "details": "optional", "signature": "0x…" }
 * Reasons and the message to sign are in the submission's decision.complain.
 * Disagreeing with the decision is not a valid complaint.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)
  const { receipt, playlist } = loaded
  const body = await readJsonBody(req)
  if (body === null) return error(400, 'invalid_body', 'body must be JSON: {"reason":"copy_paste","details":"…","signature":"0x…"}')
  try {
    const result = await fileComplaint(receipt, body.reason, body.details, body.signature)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist, null, await feeFor(receipt)) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
