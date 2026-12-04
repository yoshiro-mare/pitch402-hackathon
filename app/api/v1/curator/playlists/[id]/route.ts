import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { canManage, notYourPlaylist, requireCurator } from '@/lib/curator'
import { parseName, parseWallet, serializeCuratorPlaylist } from '@/lib/curator-playlists'
import { applyPricingEdit } from '@/lib/pricing'
import { getPlaylist, listWaitlist, updatePlaylist, type PlaylistPatch, type WaitlistEntry } from '@/lib/store'

export const dynamic = 'force-dynamic'

async function load(req: NextRequest, id: string, opts: { session?: boolean } = {}) {
  const r = await requireCurator(req, opts)
  if ('response' in r) return { response: r.response } as const
  const playlist = await getPlaylist(id)
  if (!playlist) return { response: error(404, 'playlist_not_found', `no playlist with id "${id}"`) } as const
  if (!canManage(r.auth, playlist)) return { response: notYourPlaylist(id) } as const
  return { auth: r.auth, playlist } as const
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const loaded = await load(req, (await params).id)
  if ('response' in loaded) return loaded.response
  const { playlist } = loaded
  const [current, next] = await Promise.all([
    listWaitlist(playlist.id, playlist.cycle),
    listWaitlist(playlist.id, playlist.cycle + 1),
  ])
  return json({
    ...serializeCuratorPlaylist(baseUrl(req), playlist),
    // Contact details are shown to the curator only, never on the public API.
    waitlist: {
      this_cycle: current.map(curatorWaitlistView),
      next_cycle: next.map(curatorWaitlistView),
    },
  })
}

function curatorWaitlistView(e: WaitlistEntry) {
  return {
    id: e.id,
    cycle: e.cycle,
    wallet: e.wallet,
    track_uri: e.trackUri,
    term: e.term,
    contact: e.contact,
    joined_at: e.createdAt,
    status: e.status,
    submission_id: e.receiptId,
  }
}

/**
 * Change a playlist's name, prices or payout wallet. Every field is optional:
 *
 *   { "name": "...",
 *     "tiers": { "top": "25", "shelf": "2" },          // USDC per tier, by tier id
 *     "term_multipliers": { "3m": 3, "1y": 8 },        // cycle stays 1
 *     "payout_wallet": "0x..." }                        // wallet session only
 *
 * New prices apply to the next quote. Paid submissions keep the price they paid.
 * An agent key may change name and prices; only a wallet session may move payouts.
 */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const loaded = await load(req, (await params).id)
  if ('response' in loaded) return loaded.response
  const { auth, playlist } = loaded

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return error(400, 'invalid_body', 'Send a JSON object.')
  }

  const patch: PlaylistPatch = {}
  if (body.name !== undefined) {
    const name = parseName(body.name)
    if ('error' in name) return error(400, 'invalid_name', name.error)
    patch.name = name.name
  }
  if (body.tiers !== undefined || body.term_multipliers !== undefined) {
    const edited = applyPricingEdit(playlist.pricing, { tiers: body.tiers, term_multipliers: body.term_multipliers })
    if ('error' in edited) return error(400, 'invalid_pricing', edited.error)
    patch.pricing = edited.pricing
  }
  if (body.payout_wallet !== undefined) {
    if (auth.kind === 'agent') {
      return error(403, 'session_required', 'Agent keys cannot change the payout wallet. Sign in with the curator wallet.')
    }
    const wallet = parseWallet(body.payout_wallet)
    if ('error' in wallet) return error(400, 'invalid_payout_wallet', wallet.error)
    patch.curatorWallet = wallet.wallet
  }
  if (Object.keys(patch).length === 0) {
    return error(400, 'nothing_to_change', 'Send at least one of name, tiers, term_multipliers, payout_wallet.')
  }

  const updated = await updatePlaylist(playlist.id, patch)
  if (!updated) return error(404, 'playlist_not_found', `no playlist with id "${playlist.id}"`)
  return json({
    ...serializeCuratorPlaylist(baseUrl(req), updated),
    note: 'New prices apply to the next quote. Paid submissions keep the price they paid; open reviews keep their payout wallet.',
  })
}
