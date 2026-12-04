import { type NextRequest } from 'next/server'
import { error, json } from '@/lib/http'
import { requireCurator, revokeAgentKey } from '@/lib/curator'

export const dynamic = 'force-dynamic'

/** Revoke one agent key. Needs a wallet session. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const r = await requireCurator(req, { session: true })
  if ('response' in r) return r.response
  const { id } = await params
  const revoked = await revokeAgentKey(r.auth.curator.id, id)
  if (!revoked) return error(404, 'key_not_found', `no active agent key "${id}" on this account`)
  return json({ id, revoked: true })
}
