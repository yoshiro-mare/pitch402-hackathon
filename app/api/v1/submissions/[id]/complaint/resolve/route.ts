import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { authenticate } from '@/lib/curator'
import { ReviewError, loadSubmission, resolveComplaint, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'
import { readJsonBody } from '@/lib/body'

export const dynamic = 'force-dynamic'

/**
 * Pitch402's ruling on a complaint. Operator only (PITCH402_CURATOR_TOKEN):
 * a curator never rules on complaints about their own reviews.
 *   { "upheld": false, "note": "The feedback names the track's bridge and mix." }
 *   { "upheld": true,  "note": "…", "refund_tx": "0x…" }
 * Upholding needs the transaction that already refunded the paying wallet from
 * Pitch402's fee revenue; it is checked on Base Sepolia before it is recorded.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticate(req)
  if (!auth || auth.kind !== 'admin') {
    return error(403, 'operator_only', 'Only the Pitch402 operator can rule on complaints.')
  }
  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)
  const { receipt, playlist } = loaded
  const body = await readJsonBody(req)
  if (body === null) return error(400, 'invalid_body', 'body must be JSON: {"upheld":true,"note":"…","refund_tx":"0x…"}')
  try {
    const result = await resolveComplaint(receipt, body.upheld, body.note, body.refund_tx)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist, null, await feeFor(receipt)) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
