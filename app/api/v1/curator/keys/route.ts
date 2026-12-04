import { type NextRequest } from 'next/server'
import { error, json } from '@/lib/http'
import { createAgentKey, listAgentKeys, requireCurator } from '@/lib/curator'

export const dynamic = 'force-dynamic'

const serialize = (k: Awaited<ReturnType<typeof listAgentKeys>>[number]) => ({
  id: k.id,
  label: k.label,
  prefix: k.prefix,
  created_at: k.createdAt,
  revoked_at: k.revokedAt,
})

/** The curator's agent keys. The secret is never shown again after creation. */
export async function GET(req: NextRequest) {
  const r = await requireCurator(req, { session: true })
  if ('response' in r) return r.response
  return json({ keys: (await listAgentKeys(r.auth.curator.id)).map(serialize) })
}

/**
 * Mint a key for the curator's own agent. Body (optional): { "label": "my agent" }.
 * The key can list and review submissions and edit prices on the curator's
 * playlists. It cannot mint other keys. Needs a wallet session.
 */
export async function POST(req: NextRequest) {
  const r = await requireCurator(req, { session: true })
  if ('response' in r) return r.response
  let label: string | null = null
  try {
    const body = (await req.json()) as { label?: unknown }
    if (typeof body.label === 'string' && body.label.trim()) label = body.label.trim().slice(0, 60)
  } catch {
    // label is optional
  }
  const existing = await listAgentKeys(r.auth.curator.id)
  if (existing.filter((k) => !k.revokedAt).length >= 10) {
    return error(409, 'too_many_keys', 'A curator can hold 10 active agent keys. Revoke one first.')
  }
  const created = await createAgentKey(r.auth.curator.id, label)
  return json(
    {
      key: created.key,
      ...serialize(created),
      note: 'Store this now; it is not shown again. Send it as Authorization: Bearer <key>.',
    },
    { status: 201 },
  )
}
