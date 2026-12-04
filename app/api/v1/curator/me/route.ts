import { type NextRequest } from 'next/server'
import { baseUrl, json } from '@/lib/http'
import { requireCurator, serializeCurator } from '@/lib/curator'
import { curatorPlaylists, serializeCuratorPlaylist } from '@/lib/curator-playlists'
import { trustSummary } from '@/lib/trust'

export const dynamic = 'force-dynamic'

/** Who am I, and which playlists do I run. Works with a session or an agent key. */
export async function GET(req: NextRequest) {
  const r = await requireCurator(req)
  if ('response' in r) return r.response
  const base = baseUrl(req)
  const playlists = await curatorPlaylists(r.auth.curator.id)
  return json({
    curator: serializeCurator(r.auth.curator),
    authenticated_with: r.auth.kind,
    // What artists and their agents see about you.
    public_trust: await trustSummary(base, r.auth.curator.id),
    playlists: playlists.map((p) => serializeCuratorPlaylist(base, p)),
    links: {
      submissions: `${base}/api/v1/curator/submissions?status=pending_review`,
      create_playlist: `${base}/api/v1/curator/playlists`,
      agent_keys: `${base}/api/v1/curator/keys`,
    },
  })
}
