import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { canManage, notYourPlaylist, requireCurator } from '@/lib/curator'
import { parseName, parseWallet, serializeCuratorPlaylist } from '@/lib/curator-playlists'
import { parseReviewPrice } from '@/lib/pricing'
import { AI_POLICIES, PAYOUT_TOKENS, isPayoutToken } from '@/config/pitch402.config'
import { isAiPolicy, parseGenres } from '@/lib/listing'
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
 * Change a playlist's listing. Every field is optional:
 *
 *   { "name": "...",
 *     "review_price": "2",                    // USDC per review, one flat price
 *     "genres": ["indie pop", "lo-fi"],       // at most 5
 *     "ai_policy": "disclosed",               // open | disclosed | no_generated | no_ai
 *     "payout_wallet": "0x...",               // wallet session only
 *     "payout_token": "ETH" }                 // USDC | ETH | WETH, via Uniswap (docs/UNISWAP.md)
 *
 * A new price applies to the next quote. Paid submissions keep the price they
 * paid. An agent key may change everything but the payout wallet.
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
    return error(400, 'tiers_removed', 'Price tiers and term multipliers were removed in v3. Set one flat "review_price".')
  }
  if (body.review_price !== undefined) {
    const price = parseReviewPrice(body.review_price)
    if ('error' in price) return error(400, 'invalid_pricing', price.error)
    patch.pricing = { reviewPrice: price.price }
  }
  if (body.genres !== undefined) {
    const genres = parseGenres(body.genres)
    if ('error' in genres) return error(400, 'invalid_genres', genres.error)
    patch.genres = genres.genres
  }
  if (body.ai_policy !== undefined) {
    if (!isAiPolicy(body.ai_policy)) {
      return error(400, 'invalid_ai_policy', `ai_policy must be one of ${AI_POLICIES.join(', ')}`)
    }
    patch.aiPolicy = body.ai_policy
  }
  if (body.payout_wallet !== undefined) {
    if (auth.kind === 'agent') {
      return error(403, 'session_required', 'Agent keys cannot change the payout wallet. Sign in with the curator wallet.')
    }
    const wallet = parseWallet(body.payout_wallet)
    if ('error' in wallet) return error(400, 'invalid_payout_wallet', wallet.error)
    patch.curatorWallet = wallet.wallet
  }
  if (body.payout_token !== undefined) {
    // An agent key may set it: the money still goes to the same payout wallet,
    // only in a different, allowlisted token, with a minimum enforced onchain.
    const token = typeof body.payout_token === 'string' ? body.payout_token.toUpperCase() : body.payout_token
    if (!isPayoutToken(token)) {
      return error(400, 'invalid_payout_token', `payout_token must be one of ${PAYOUT_TOKENS.join(', ')}`, { got: body.payout_token })
    }
    patch.payoutToken = token
  }
  if (Object.keys(patch).length === 0) {
    return error(400, 'nothing_to_change', 'Send at least one of name, review_price, genres, ai_policy, payout_wallet, payout_token.')
  }

  const updated = await updatePlaylist(playlist.id, patch)
  if (!updated) return error(404, 'playlist_not_found', `no playlist with id "${playlist.id}"`)
  return json({
    ...serializeCuratorPlaylist(baseUrl(req), updated),
    note: 'New prices apply to the next quote. Paid submissions keep the price they paid; open reviews keep their payout wallet. The payout token applies to every decision from now on, open reviews included.',
  })
}
