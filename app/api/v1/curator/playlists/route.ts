import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { requireCurator } from '@/lib/curator'
import {
  curatorPlaylists,
  parseName,
  parsePlaylistId,
  parseWallet,
  serializeCuratorPlaylist,
} from '@/lib/curator-playlists'
import { PlaylistExistsError, createPlaylist } from '@/lib/store'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const r = await requireCurator(req)
  if ('response' in r) return r.response
  const base = baseUrl(req)
  return json({ playlists: (await curatorPlaylists(r.auth.curator.id)).map((p) => serializeCuratorPlaylist(base, p)) })
}

/**
 * Open a new playlist. Body: { "id": "late-night-indie", "name": "Late Night Indie", "payout_wallet"?: "0x..." }.
 * Payouts go to the signed-in wallet unless payout_wallet says otherwise.
 * Starts on default prices; change them with PATCH. Needs a wallet session.
 */
export async function POST(req: NextRequest) {
  const r = await requireCurator(req, { session: true })
  if ('response' in r) return r.response
  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return error(400, 'invalid_body', 'Send JSON: { "id": "...", "name": "..." }')
  }
  const id = parsePlaylistId(body.id)
  if ('error' in id) return error(400, 'invalid_id', id.error)
  const name = parseName(body.name)
  if ('error' in name) return error(400, 'invalid_name', name.error)
  const wallet = body.payout_wallet === undefined ? { wallet: r.auth.curator.wallet } : parseWallet(body.payout_wallet)
  if ('error' in wallet) return error(400, 'invalid_payout_wallet', wallet.error)

  try {
    const playlist = await createPlaylist({
      id: id.id,
      name: name.name,
      curator: r.auth.curator.name ?? r.auth.curator.wallet,
      curatorId: r.auth.curator.id,
      curatorWallet: wallet.wallet,
    })
    const base = baseUrl(req)
    return json(
      {
        ...serializeCuratorPlaylist(base, playlist),
        next_step: 'Connect your Spotify playlist so accepted tracks can be added and verified.',
      },
      { status: 201 },
    )
  } catch (err) {
    if (err instanceof PlaylistExistsError) return error(409, 'playlist_exists', err.message)
    throw err
  }
}
