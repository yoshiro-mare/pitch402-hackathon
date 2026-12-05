import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'

import { ReviewError, verifySubmission, loadSubmission, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'

export const dynamic = 'force-dynamic'

/**
 * Is the accepted track on the curator's playlist right now? Anyone may call
 * this, the artist's agent included: the answer comes from Spotify, not from
 * the caller. Payment never depends on it; it feeds the public "kept" record.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {

  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)
  const { receipt, playlist } = loaded
  try {
    const result = await verifySubmission(playlist, receipt)
    return json({ ...result, ...serializeSubmission(baseUrl(req), receipt, playlist, null, await feeFor(receipt)) })
  } catch (err) {
    if (err instanceof ReviewError) return error(err.status, err.code, err.message, err.extra)
    throw err
  }
}
