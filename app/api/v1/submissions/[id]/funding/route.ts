import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { loadSubmission, serializeSubmission } from '@/lib/review'
import { feeFor } from '@/lib/fees'
import { readJsonBody } from '@/lib/body'
import { FundingError, verifyFundingSwap } from '@/lib/funding'
import { listByPayer, updateSubmission } from '@/lib/store'

export const dynamic = 'force-dynamic'

/**
 * Record that this review was paid with ETH: the Uniswap swap the paying wallet
 * sent just before the x402 payment.
 *   { "tx_hash": "0x…" }
 * No login: the swap is checked onchain (lib/funding.ts): sent by this
 * submission's payer to the Universal Router, succeeded, delivered at least the
 * price in USDC to the payer, within 30 minutes before the payment. One swap
 * funds one review. Sending the same hash again is a no-op.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const loaded = await loadSubmission(id)
  if (!loaded) return error(404, 'submission_not_found', `no submission with id "${id}"`)
  const { receipt, playlist } = loaded

  const body = await readJsonBody(req)
  const hash = typeof body?.tx_hash === 'string' ? body.tx_hash.trim() : ''
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash)) return error(400, 'invalid_body', 'body must be JSON: {"tx_hash":"0x…"} , the Uniswap swap transaction')

  const respond = async () => json(serializeSubmission(baseUrl(req), receipt, playlist, null, await feeFor(receipt)))
  if (receipt.funding) {
    if (receipt.funding.tx.toLowerCase() === hash.toLowerCase()) return respond()
    return error(409, 'funding_already_recorded', 'This review already records a different swap.')
  }
  if (!receipt.payer) return error(409, 'payment_not_settled', 'The payment has not settled yet, so the paying wallet is unknown. Retry in a few seconds.')

  const others = await listByPayer(receipt.payer)
  if (others.some((r) => r.id !== receipt.id && r.funding?.tx.toLowerCase() === hash.toLowerCase())) {
    return error(409, 'swap_already_used', 'That swap already funded another review.')
  }

  try {
    const funding = await verifyFundingSwap({ tx: hash as `0x${string}`, payer: receipt.payer, priceAtomic: receipt.amountAtomic, paidAt: receipt.addedAt })
    try {
      await updateSubmission(playlist.id, receipt.id, { funding })
    } catch (err) {
      if (/funding/.test(String(err))) return error(503, 'migration_pending', 'The database is missing spots.funding: run supabase/migrations/008_payment_funding.sql.')
      throw err
    }
    receipt.funding = funding
    return respond()
  } catch (err) {
    if (err instanceof FundingError) return error(422, err.code, err.message)
    throw err
  }
}
