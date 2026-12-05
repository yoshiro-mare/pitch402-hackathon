import { json } from '@/lib/http'
import { platformStats } from '@/lib/stats'

export const dynamic = 'force-dynamic'

/**
 * Platform-wide review numbers, computed from recorded submissions on every
 * playlist (v3 only). The landing page's live counters read this; agents can too.
 */
export async function GET() {
  return json(await platformStats())
}
