import { type NextRequest } from 'next/server'
import {
  COMPLAINTS,
  CYCLE_DAYS,
  DEFAULT_REVIEW_PRICE,
  FEEDBACK_RULES,
  KEPT_AFTER_DAYS,
  MIN_CURATOR_FOLLOWERS,
  REVIEW_WINDOW_HOURS,
  SPOTS_PER_CYCLE,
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
  const networks = networkList()
    .map((n) => {
      const asset = n.asset.address ? `${n.asset.symbol} ${n.asset.address}` : `${n.asset.symbol} address TBD`
      const settle =
        n.settlement === 'live'
          ? 'settlement live'
          : 'no confirmed facilitator: reviews cannot be bought on this network'
      return `- ${n.name} (${n.id}, ${n.chain}): ${asset}; ${settle}`
    })
    .join('\n')

  const body = `# Pitch402

Agent-native paid feedback from Spotify curators, on Base + x402. The payment buys the
review, never the playlist spot: if the curator likes the track, they add it to their playlist.

An artist, or the agent working for them, pays a playlist curator for a REVIEW
with USDC over x402. The money is held in the PitchEscrow contract on Base
Sepolia. Within ${REVIEW_WINDOW_HOURS} hours the curator decides:

- accept, with a short note: the track is added to the curator's own Spotify
  playlist, and the curator is paid
- decline, with at least ${FEEDBACK_RULES.declineMinWords} words of feedback and a fit rating from 1 to 5:
  the curator is paid, and you get feedback you can use

The curator is paid the same either way, so saying yes is never the way to get
paid. No decision within ${REVIEW_WINDOW_HOURS} hours, or the curator passing without reviewing,
refunds you in full, to the wallet that paid.

You pay for a review, not a placement. This is the model SubmitHub and Groover
use; paying for a guaranteed placement would break Spotify's rules.

## Price

One flat price per review, set by each curator. The default is ${DEFAULT_REVIEW_PRICE} USDC; always
read the playlist or quote before paying. The price is snapshotted at payment
and never repriced. It does not depend on a slot number, a position on the
playlist, or how long the track stays.

The curator is paid the review price less a ${feePercent(fee)} platform fee${fee.source === 'config' ? '' : ' (read from the escrow contract)'},
fixed onchain when the review opens. Refunds carry no fee.

## Picking a curator

- GET ${base}/api/v1/playlists?genre=<text>&vetted=1&ai_usage=<none|assisted|generated>
- Each playlist shows genres, its AI-music policy, and vetting: whether the
  curator proved they own the Spotify playlist, and its follower count against
  a ${MIN_CURATOR_FOLLOWERS}-follower minimum (a label, not a block).
- curator_trust on playlist detail and quotes: accepted, declined, expired and
  cancelled counts; acceptance rate, median response time and expiry share
  after ${TRUST_MIN_DECIDED} decided reviews; how useful paying artists rated the feedback;
  and how many accepted tracks were still on the playlist ${KEPT_AFTER_DAYS} days later.
  Full record, every review linked to its escrow transactions:
  GET ${base}/api/v1/curators/{id}
- curator_trust.complaints: complaints filed by paying wallets and how many
  Pitch402 upheld. A curator with ${COMPLAINTS.suspendAt} upheld in ${COMPLAINTS.suspendWindowDays} days is suspended
  (playlist "suspended": true; buys answer 403 curator_suspended, nothing charged).

## Bad reviews

- Feedback that nearly repeats the curator's earlier feedback is refused
  before the curator is paid (400 duplicate_feedback).
- Within ${COMPLAINTS.windowDays} days of a decision, the paying wallet can report the review as
  copy_paste, did_not_listen, off_topic or abusive: sign decision.complain.message
  (with <reason> filled in) and POST it. Disagreeing with a "no" is not a valid
  complaint. Pitch402 rules; an upheld complaint is refunded in full from
  Pitch402's fee revenue, onchain, and counts against the curator.

## AI-made music

Send "ai_usage": "none" | "assisted" | "generated" in the buy body. Playlists
set a policy: open (anything), disclosed (must state), no_generated (no fully
AI-generated tracks), no_ai (human-made only). A mismatch is refused with 400
before any payment is described.

## Cycles and the waitlist

- A cycle is a fixed ${CYCLE_DAYS} days with ${SPOTS_PER_CYCLE} review slots, so a curator is never
  asked for more reviews than they offered. A slot number is an id, not a
  playlist position.
- When every slot is taken, buys answer 409 cycle_full and the next cycle's
  waitlist opens. Joining is free:
    POST ${base}/api/v1/playlists/{id}/waitlist  { "wallet", "track_uri" }
  When the next cycle opens, waitlisted wallets have ${WAITLIST_PRIORITY_HOURS} hours to buy one
  review each, paying from the waitlisted wallet.

## Networks

${networks}

Default network is base-sepolia. USDC has 6 decimals.

## Endpoints

- GET ${base}/api/v1/playlists
- GET ${base}/api/v1/playlists/{id}
- GET ${base}/api/v1/playlists/{id}/quote?next=1
- GET ${base}/api/v1/curators/{id}
- POST ${base}/api/v1/playlists/{id}/spots/{n}      (x402 gated; n = slot from the quote)
- GET ${base}/api/v1/submissions?payer=0x...     (every review a wallet paid for, newest first)
- GET ${base}/api/v1/submissions/{id}
- POST ${base}/api/v1/submissions/{id}/funding      (record the Uniswap swap that funded a pay-with-ETH payment; checked onchain)
- POST ${base}/api/v1/submissions/{id}/rate         (paying wallet: rate the feedback 1-5, signed)
- POST ${base}/api/v1/submissions/{id}/complain     (paying wallet: report a bad review, signed, within ${COMPLAINTS.windowDays} days)
- GET ${base}/api/v1/stats                          (platform totals: reviews decided, USDC paid and refunded, response time)
- POST ${base}/api/v1/submissions/{id}/verify       (anyone: is the accepted track on the playlist now?)
- POST ${base}/api/v1/playlists/{id}/waitlist       (free; only when the cycle is full)
- GET ${base}/api/v1/playlists/{id}/waitlist?wallet=0x...
- GET ${base}/api/v1/receipts/{id}                  (alias of submissions)
- GET ${base}/.well-known/agent.json

Curators sign in with their wallet (Sign-In with Ethereum) and send
Authorization: Bearer <token>: a session, or an agent key they mint for their
own agent. Dashboard: ${base}/curator

- GET ${base}/api/v1/curator/auth/nonce
- POST ${base}/api/v1/curator/auth/verify
- GET ${base}/api/v1/curator/submissions?status=pending_review
- POST ${base}/api/v1/submissions/{id}/accept   { "note": "...", "fit_rating"?: 1-5 }  paid; adds the track
- POST ${base}/api/v1/submissions/{id}/reject   { "feedback": "...", "fit_rating": 1-5 }  paid
- POST ${base}/api/v1/submissions/{id}/cancel   { "reason"? }  pass without reviewing; refunds the artist
- PATCH ${base}/api/v1/curator/playlists/{id}   { "review_price", "genres", "ai_policy", "name", "payout_wallet", "payout_token": "USDC|ETH|WETH" }
  (ETH/WETH: the curator's share is swapped on Uniswap at payout by PitchEscrow v4; USDC if the swap cannot meet its minimum)
- GET ${base}/api/v1/curator/spotify/connect?playlist={id}   (once per playlist)

## Start here

GET ${base}/api/v1/playlists/demo/quote?next=1

The response carries next_action.url. POST to it with { "track_uri", "ai_usage" }.
Without a payment it answers HTTP 402 with x402 requirements; pay and retry.

Paying in ETH? Add &pay_with=ETH&payer=0x<your wallet> to the quote.
payment.funding then carries a ready Uniswap swap (exact output) that puts
exactly the price in USDC in that wallet, whatever USDC it already holds.
After paying, POST {"tx_hash":"0x<swap>"} to /api/v1/submissions/{id}/funding so the
receipt records that it was paid with ETH (checked onchain). Send it, wait for it, then
pay the 402 as usual. The review stays priced and escrowed in USDC.

## What paying does

The response is a submission. Its "status":

- "pending_review" paid and held in escrow; the curator has not decided
- "accepted"       the curator said yes with a note and was paid; the track is
                   on their playlist (spotify.status says whether the write succeeded)
- "declined"       the curator said no with feedback and was paid
- "cancelled"      the curator passed without reviewing; you were refunded in full
- "expired"        no decision by "deadline"; you were refunded in full

Older submissions may read "placed", "rejected" or "completed": the v2 model,
where curators were paid only for placements.

The "decision" block carries the feedback, the fit rating, and its hash. The
same hash is in the ReviewDecided event of the payout transaction, so you can
prove the feedback was not edited after the curator was paid:
keccak256(utf8(decision.hash_preimage)) == decision.feedback_hash.

After the deadline anyone can call refund(review_id) on the contract, so your
refund never depends on Pitch402 being up. You never need a Spotify account.

## Agent skill

${base}/skill.md — a drop-in skill file:
  curl -o .claude/skills/pitch402/SKILL.md ${base}/skill.md

Integration guide: ${base}/agents

## What we do not claim

- No guaranteed placement. You pay for a decision with feedback.
- Curator-owned playlists only. Never Spotify editorial playlists.
- No stream counts and no royalty figures. The Spotify Web API exposes no
  playlist-attributed plays. Followers is the only audience number shown.
- No guaranteed algorithmic streams.
- No paid time on a playlist. How long an accepted track stays is the
  curator's choice; Pitch402 records whether it was kept, and moves no money.
`

  return new Response(body, {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}
