import { json } from '@/lib/http'
import { reconcile } from '@/lib/review'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Background upkeep for paid reviews: opens escrow for any settled payment
 * whose open did not land, and refunds every review past its deadline.
 *
 * Public on purpose. It only does what the server already owes, or what the
 * contract lets anyone do after a deadline, so calling it more often only makes
 * refunds arrive sooner. Vercel Cron calls it with GET.
 */
async function run() {
  return json({ ran_at: new Date().toISOString(), ...(await reconcile()) })
}

export const GET = run
export const POST = run
