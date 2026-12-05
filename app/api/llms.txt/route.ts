import { type NextRequest } from 'next/server'
import {
  CYCLE_DAYS,
  SPOTS_PER_CYCLE,
  TERM_CYCLES,
  TERM_MULTIPLIERS,
  TIERS,
  TRUST_MIN_DECIDED,
  WAITLIST_PRIORITY_HOURS,
  networkList,
} from '@/config/pitch402.config'
import { baseUrl } from '@/lib/http'
import { currentFee, feePercent } from '@/lib/fees'

export const dynamic = 'force-dynamic'

// Served at /llms.txt via a rewrite in next.config.mjs.
export async function GET(req: NextRequest) {
  const base = baseUrl(req)
  const fee = await currentFee()
  const tiers = TIERS.map((t) =>
    t.from === t.to ? `- spot ${t.from}: ${t.price} USDC` : `- spots ${t.from}-${t.to}: ${t.price} USDC`,
  ).join('\n')
  const terms = Object.entries(TERM_MULTIPLIERS)
    .map(([term, multiplier]) => {
      const cycles = TERM_CYCLES[term as keyof typeof TERM_CYCLES]
      return `- ${term}: ${multiplier}x price, ${cycles} cycle${cycles === 1 ? '' : 's'} (${cycles * CYCLE_DAYS} days)`
    })
    .join('\n')
  const networks = networkList()
    .map((n) => {
      const asset = n.asset.address ? `${n.asset.symbol} ${n.asset.address}` : `${n.asset.symbol} address TBD`
      const settle =
        n.settlement === 'live'
          ? `settlement live via ${n.facilitator}`
          : 'no confirmed facilitator — spots cannot be bought on this network'
      return `- ${n.name} (${n.id}, ${n.chain}): ${asset}; ${settle}`
    })
    .join('\n')

  const body = `# Pitch402

Agent-native paid playlist pitching on Base + x402 + Spotify.

A curator opens a ${SPOTS_PER_CYCLE}-spot playlist. An artist or agent pays for a review of a
numbered spot with USDC via x402. The money is held in the PitchEscrow contract
on Base Sepolia. The curator is paid only if they accept and the track is
verified on their own Spotify playlist within 72 hours. Otherwise the artist is
refunded in full, to the wallet that paid.

You pay for a review, not a guaranteed placement. The curator decides.

## Default prices (USDC, per cycle)

Each curator sets their own prices per playlist. These are the defaults; always
read the playlist or quote before paying.

${tiers}

## Term multipliers

${terms}

Price is snapshotted at payment. A paid spot is never repriced. When a spot is
taken, the quote endpoint returns the next free spot and its price.

## Cycles, terms and the waitlist

- A cycle is a fixed ${CYCLE_DAYS} days from when it opens. Every playlist and
  quote response carries cycle_info.ends_at.
- A term starts in the cycle the placement is verified in and runs to the end
  of the last cycle it covers. Buying late in a cycle gets less time in it;
  quotes carry term_ends_at_if_placed_now.
- 3m and 1y placements roll into the following cycles and keep their spot
  number. They are never charged again.
- When a term ends, the submission becomes "completed" and Pitch402 takes the
  track off the curator's playlist.
- A daily check reads the curator's playlist. If a track is missing before its
  term ends, the submission records term_status.removed_early_at. The escrow was
  already released, so no money moves; it is a public mark against the curator.
- When all ${SPOTS_PER_CYCLE} spots are taken, buys answer 409 cycle_full and the
  next cycle's waitlist opens. Joining is free:
    POST ${base}/api/v1/playlists/{id}/waitlist  { "wallet", "track_uri", "term"? }
  When the next cycle opens, waitlisted wallets have ${WAITLIST_PRIORITY_HOURS} hours to buy one spot
  each, through x402, paying from the waitlisted wallet. A payment from any other
  wallet in that window answers 409 waitlist_priority and is not charged.
  GET ${base}/api/v1/playlists/{id}/waitlist?wallet=0x... shows your place in line.

## Networks

${networks}

Default network is base-sepolia. Choose another with ?network=<id> on a quote,
or a "network" field in the buy body. Prices are the same USDC amounts on every
network. Settlement is verified on Base Sepolia only.

## Endpoints

- GET ${base}/api/v1/playlists
- GET ${base}/api/v1/playlists/{id}
- GET ${base}/api/v1/playlists/{id}/quote?spot=N
- GET ${base}/api/v1/playlists/{id}/quote?next=1
- GET ${base}/api/v1/curators/{id}                 (a curator's public record; id or wallet)
- POST ${base}/api/v1/playlists/{id}/waitlist     (free; only when the cycle is full)
- GET ${base}/api/v1/playlists/{id}/waitlist?wallet=0x...
- POST ${base}/api/v1/playlists/{id}/spots/{n}   (x402 gated)
- GET ${base}/api/v1/submissions/{id}            (status, deadline, escrow transactions)
- POST ${base}/api/v1/submissions/{id}/verify    (anyone: release escrow if the track is on the playlist)
- GET ${base}/api/v1/receipts/{id}               (v1 alias of submissions)
- GET ${base}/.well-known/agent.json

Curators sign in with their wallet (Sign-In with Ethereum), then send
Authorization: Bearer <token>. The token is a session, or an agent key the
curator mints for their own agent. Dashboard: ${base}/curator

- GET ${base}/api/v1/curator/auth/nonce          (fields of the SIWE message to sign)
- POST ${base}/api/v1/curator/auth/verify        ({ message, signature } -> session token)
- GET ${base}/api/v1/curator/me
- GET ${base}/api/v1/curator/submissions?status=pending_review
- POST ${base}/api/v1/submissions/{id}/accept    (adds the track, verifies, releases escrow)
- POST ${base}/api/v1/submissions/{id}/reject    (refunds the artist onchain)
- POST ${base}/api/v1/curator/playlists          (open a playlist; session only)
- PATCH ${base}/api/v1/curator/playlists/{id}    (name, tiers, term_multipliers; payout_wallet needs a session)
- POST ${base}/api/v1/curator/keys               (mint an agent key; session only)
- GET ${base}/api/v1/curator/spotify/connect?playlist={id}   (once per playlist)

An accepted review pays the curator the amount less a ${feePercent(fee)} platform fee${fee.source === 'config' ? '' : ' (read from the escrow contract)'},
fixed onchain when the review opens: getReview(review_id).feeBps. Rejections and expiries refund the artist in full.

## Agent skill

${base}/skill.md — a drop-in skill file. An agent that can install skills can
fetch this and it will know how to buy without further instruction:

  curl -o .claude/skills/pitch402/SKILL.md ${base}/skill.md

## Integration guide

${base}/agents — how an agent buys a spot, with runnable snippets, the wallet
policy we use, and what Pitch402 does not claim.

## Start here

GET ${base}/api/v1/playlists/demo/quote?next=1

The response carries next_action.url — POST to it to buy the quoted spot.

## What paying does

Paying for spot N opens a review and holds the spot. The response is a
submission. Its "status" moves through:

- "pending_review" — paid and held in escrow; the curator has not decided
- "accepted"       — the curator said yes; escrow releases once the track is
                     verified on their playlist
- "placed"         — verified on the playlist; escrow released to the curator
- "rejected"       — the curator said no; you were refunded onchain
- "expired"        — no verified placement by "deadline"; you were refunded
- "completed"      — placed for the full paid term, which has ended

The "escrow" block names the contract, the review_id and every transaction.
After the deadline anyone can call refund(review_id) on the contract, so your
refund never depends on Pitch402 being up.

You never need a Spotify account. Only the curator authorizes Spotify, once.

## Before you pay: the curator's record

Playlist detail and quotes carry curator_trust: how many reviews this curator
accepted, rejected and let expire, and how much was refunded. Acceptance rate,
median response time and expiry share appear only after ${TRUST_MIN_DECIDED} decided reviews;
before that the label is "new" and you get raw counts. The full record, with
every review linked to its escrow transactions and how to recompute it
onchain, is at curator_trust.profile_url.

## Payment

x402. Base Sepolia (eip155:84532). You pay the escrow contract directly; the
payment-required response names it as payTo. Pitch402 settles the signed
payment itself, using x402's facilitator code.
HashKey Chain Testnet (eip155:133) is advertised for network coverage, but no
facilitator is confirmed for it, so payments there cannot settle yet — use the
demo payment header on that network, or pay on Base Sepolia.
USDC has 6 decimals.

## What we do not claim

- Settlement on HashKey Chain Testnet. It is listed for network coverage only;
  live facilitator settle is verified on Base Sepolia.
- Curator-owned playlists only. Never Spotify editorial placement.
- No stream counts and no royalty figures. The Spotify Web API exposes no
  playlist-attributed plays. Any future estimate comes from curator-uploaded
  Spotify for Artists data and is labeled Estimate.
- No guaranteed algorithmic streams.
- No guaranteed placement. A payment buys a review; a rejection is refunded.
- No refund for early removal. Escrow releases once, at verification; a track
  removed before its term ends is recorded publicly, not refunded.
`

  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}
