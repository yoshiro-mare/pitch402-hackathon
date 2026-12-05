import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { ReviewError, loadSubmission, rateFeedback, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'
import { readJsonBody } from '@/lib/body'

export const dynamic = 'force-dynamic'

/**
 * The paying artist rates the curator's feedback, once, 1 (useless) to 5 (very
 * useful). No login: the body carries a signature of the rating message from
 * the wallet that paid, which an agent wallet can produce on its own.
 *   { "usefulness": 4, "signature": "0x…" }
 * The message to sign is in the submission's decision.rate.message.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)
  const { receipt, playlist } = loaded
  const body = await readJsonBody(req)
  if (body === null) return error(400, 'invalid_body', 'body must be JSON: {"usefulness":4,"signature":"0x…"}')
  try {
    const result = await rateFeedback(receipt, body.usefulness, body.signature)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist, null, await feeFor(receipt)) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
