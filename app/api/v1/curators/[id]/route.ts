import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { curatorProfile } from '@/lib/trust'

export const dynamic = 'force-dynamic'

/**
 * A curator's public record, by account id (cur_…) or wallet. No auth: this
 * is what an artist's agent reads before paying. See docs/TRUST.md.
 */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const profile = await curatorProfile(baseUrl(req), decodeURIComponent(id))
  if (!profile) return error(404, 'curator_not_found', `no curator with id or wallet "${id}"`)
  return json(profile)
}
