import { json } from '@/lib/http'
import { reconcile } from '@/lib/review'
import { sweepTerms } from '@/lib/cycle'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Daily upkeep, run by Vercel Cron:
 *
 * - reviews: opens escrow for any settled payment whose open did not land, and
 *   refunds every review past its deadline
 * - terms: moves each playlist to its current cycle (rolling 3m/1y placements
 *   over), checks every live placement is still on the curator's playlist, and
 *   takes tracks whose term ended off it. See docs/CYCLES.md.
 *
 * Public on purpose. It only does what the server already owes, or what the
 * contract lets anyone do after a deadline, so calling it more often only makes
 * refunds and term checks happen sooner.
 */
async function run() {
  const reviews = await reconcile()
  const terms = await sweepTerms()
  return json({ ran_at: new Date().toISOString(), ...reviews, terms })
}

export const GET = run
export const POST = run
