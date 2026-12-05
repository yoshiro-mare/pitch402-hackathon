import { type NextRequest } from 'next/server'
import { baseUrl, json } from '@/lib/http'
import { listPlaylists, nextFreeSpot, spotsRemaining, activeSold } from '@/lib/store'
import { priceFor } from '@/lib/pricing'
import { cycleEnd } from '@/lib/cycle'
import { matchesGenre, serializeVetting } from '@/lib/listing'

export const dynamic = 'force-dynamic'

/**
 * Open playlists. Filters an agent can use to pick curators:
 *   ?genre=pop        substring match on the curator's genre tags
 *   ?vetted=1         only playlists at or above the follower minimum
 *   ?ai_usage=generated|assisted|none  only playlists that accept a track declared this way
 */
export async function GET(req: NextRequest) {
  const base = baseUrl(req)
  const search = req.nextUrl.searchParams
  const genre = search.get('genre')
  const vettedOnly = search.get('vetted') === '1'
  const aiUsage = search.get('ai_usage')

  const playlists = (await listPlaylists())
    .filter((p) => matchesGenre(p, genre))
    .filter((p) => !vettedOnly || serializeVetting(p).meets_minimum)
    .filter((p) => {
      if (aiUsage === 'generated') return p.aiPolicy === 'open' || p.aiPolicy === 'disclosed'
      if (aiUsage === 'assisted') return p.aiPolicy !== 'no_ai'
      return true
    })
    .map((playlist) => {
      const next = nextFreeSpot(playlist)
      const vetting = serializeVetting(playlist)
      return {
        id: playlist.id,
        name: playlist.name,
        curator: playlist.curator,
        curator_id: playlist.curatorId,
        genres: playlist.genres,
        ai_policy: playlist.aiPolicy,
        followers: vetting.followers,
        meets_follower_minimum: vetting.meets_minimum,
        cycle: playlist.cycle,
        cycle_ends_at: cycleEnd(playlist),
        status: playlist.status,
        review_slots_per_cycle: playlist.spotsPerCycle,
        reviews_sold: activeSold(playlist).length,
        slots_remaining: spotsRemaining(playlist),
        review_price: priceFor(playlist.pricing).amount,
        currency: 'USDC',
        // v2 names, kept for existing clients
        spots_per_cycle: playlist.spotsPerCycle,
        spots_sold: activeSold(playlist).length,
        spots_remaining: spotsRemaining(playlist),
        next_free_spot: next,
        next_price: next ? priceFor(playlist.pricing).amount : null,
        url: `${base}/api/v1/playlists/${playlist.id}`,
        quote_url: `${base}/api/v1/playlists/${playlist.id}/quote?next=1`,
        curator_profile_url: playlist.curatorId ? `${base}/api/v1/curators/${playlist.curatorId}` : null,
        waitlist_url: playlist.status === 'full' ? `${base}/api/v1/playlists/${playlist.id}/waitlist` : null,
      }
    })

  return json({
    playlists,
    count: playlists.length,
    filters: { genre, vetted: vettedOnly, ai_usage: aiUsage },
    note: 'Every playlist sells reviews at one flat price. The curator is paid for a decision with feedback; accepted tracks are added to their own Spotify playlist.',
  })
}
