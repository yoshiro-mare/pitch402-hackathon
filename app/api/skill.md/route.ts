import { type NextRequest } from 'next/server'
import { baseUrl } from '@/lib/http'
import {
  CYCLE_DAYS,
  SPOTS_PER_CYCLE,
  TERM_CYCLES,
  TERM_MULTIPLIERS,
  TIERS,
  WAITLIST_PRIORITY_HOURS,
} from '@/config/pitch402.config'

export const dynamic = 'force-dynamic'

/**
 * A buyer skill, served over HTTP so an agent can install it without us
 * publishing a package.
 *
 *   curl -o .claude/skills/pitch402/SKILL.md https://…/skill.md
 *
 * The skill in .claude/skills/pitch402 in our own repo is the opposite of this
 * one: it teaches an agent to *build* Pitch402. This teaches an agent to buy
 * from it, and assumes nothing about who is running it.
 *
 * Served rather than committed so the prices in it are the prices the API
 * charges, always.
 */
export async function GET(req: NextRequest) {
  const base = baseUrl(req)
  const tiers = TIERS.map((t) => `| ${t.from === t.to ? t.from : `${t.from}-${t.to}`} | ${t.price} |`).join('\n')
  const terms = Object.entries(TERM_MULTIPLIERS).map(([t, m]) => `${t} = ${m}x`).join(', ')

  const body = `---
name: pitch402-buy
description: Pitch a song to a curator's Spotify playlist by paying for a refundable review with USDC over x402. Use when asked to pitch a song to a playlist, submit a track to a curator, or buy a Pitch402 spot. Requires a wallet with USDC on Base Sepolia.
---

# Pitching a track on Pitch402

Pitch402 sells reviews for numbered positions on a curator-owned Spotify
playlist. Lower spot numbers cost more. **Paying buys a review, not a
placement.** The USDC is held in the PitchEscrow contract. The curator is paid
only if they accept the track and it is verified on their playlist within 72
hours. A rejection, or no verified placement by the deadline, refunds the
wallet that paid, in full.

There is **no account, no API key and no signup**. The only requirement is a
wallet that can sign EIP-712 and holds USDC on Base Sepolia. No ETH is needed —
the x402 facilitator pays the gas, because the buyer signs an authorization
rather than sending a transaction.

Base URL: ${base}

## Before you spend anything

1. Confirm the track resolves to the song the user meant. Pass \`track_uri\` to the
   quote endpoint and read back the title and artist:

   \`\`\`
   GET ${base}/api/v1/playlists/demo/quote?next=1&track_uri=<url-or-uri>
   \`\`\`

   A track Spotify does not have is rejected here rather than after payment.

2. Confirm the spot is free and check the price. Quotes are free and
   unauthenticated. **Never assume a price**: each curator sets their own prices
   per playlist and can change them at any time, and the quote is the authority.

3. If the user did not name a spot, use \`?next=1\` for the cheapest free one, and
   tell them which spot and price you are about to commit to before you pay.

## Buying

\`\`\`
POST ${base}/api/v1/playlists/{playlist}/spots/{n}?term=cycle&network=base-sepolia
Body: {"track_uri": "spotify:track:<id>"}
\`\`\`

With no payment attached this returns **HTTP 402** with x402 payment
requirements in the \`payment-required\` header. Its \`payTo\` is the escrow
contract. Sign an EIP-3009 \`transferWithAuthorization\` and retry with the
payment header. You get 201 and a **submission** in status \`pending_review\`,
with a \`deadline\` and an \`escrow\` block naming the contract and review id.

- network: \`eip155:84532\` (Base Sepolia)
- asset: \`0x036CbD53842c5426634e7929541eC2318f3dCF7e\` (USDC, 6 decimals)

### Runnable client

\`\`\`ts
// npm i viem @x402/fetch @x402/evm
import { privateKeyToAccount } from 'viem/accounts'
import { x402Client, wrapFetchWithPayment } from '@x402/fetch'
import { registerExactEvmScheme } from '@x402/evm/exact/client'

const account = privateKeyToAccount(process.env.BUYER_PRIVATE_KEY as \`0x\${string}\`)

const client = new x402Client()
// The client default cap is $1. Set it from the quoted price or spots above the
// cheapest tier are refused before the request leaves the process.
client.setSpendControls({ maxAmountPerPayment: '$<quoted price>' })
// Without an explicit network list the scheme registers eip155:* and will sign
// on whatever chain a server names.
registerExactEvmScheme(client, { signer: account, networks: ['eip155:84532'] })

const res = await wrapFetchWithPayment(fetch, client)(
  '${base}/api/v1/playlists/demo/spots/<n>?term=cycle&network=base-sepolia',
  { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ track_uri: '<uri>' }) },
)
\`\`\`

The settlement transaction hash is in the \`payment-response\` header on the way
back. The escrow opens in the same request; \`GET submission_url\` shows its
transaction.

## After paying

Poll \`GET ${base}/api/v1/submissions/{id}\` (no more than every few minutes).
\`status\` is one of:

- \`pending_review\` — waiting for the curator
- \`accepted\` — the curator said yes; escrow releases once the track is verified
- \`placed\` — on the playlist; the curator was paid
- \`rejected\` — the curator said no; you were refunded onchain
- \`expired\` — no verified placement by the deadline; you were refunded
- \`completed\` — placed for the whole paid term, which has ended

A placed submission carries \`term_status\`: when its term ends, when the
curator's playlist was last checked, and \`removed_early_at\` if the track was
taken off before its term ended. Report that to the user if it is set; there is
no refund for it, it is a public mark against the curator.

If the curator added the track by hand, anyone may \`POST {submission_url}/verify\`
to have Pitch402 check the playlist and release the escrow.

Your refund does not depend on Pitch402: after the deadline anyone can call
\`refund(review_id)\` on the escrow contract.

## Prices

| Spot | USDC |
|------|------|
${tiers}

Term multipliers: ${terms}. There are ${SPOTS_PER_CYCLE} spots per cycle. The price
is snapshotted at payment and a paid spot is never repriced.

A cycle is a fixed ${CYCLE_DAYS} days. Terms cover ${TERM_CYCLES.cycle}, ${TERM_CYCLES['3m']} or ${TERM_CYCLES['1y']} cycles
(cycle, 3m, 1y), counted from the cycle the placement is verified in, and run
to the end of the last one. Bought late in a cycle, a \`cycle\` term is short:
tell the user \`term_ends_at_if_placed_now\` from the quote before paying.

## Check the curator first

Quotes carry \`curator_trust\`. Tell the user the curator's record before paying:
accepted / rejected / expired counts, and the rates once \`label\` is
\`established\`. If \`label\` is \`new\`, say so: there is little history.
Never present the record as a promise of acceptance.

## Report back

- the spot number and what it cost, held in escrow
- the submission URL and its deadline
- that the curator decides; a rejection is refunded
- the payment transaction, at https://sepolia.basescan.org/tx/<hash>

## Failure modes worth handling

- **409 spot_taken** — someone bought it first. The body carries
  \`next_free_spot\` and its price. Ask before buying a different spot; the user
  chose that number for a reason.
- **400 track_not_found** — Spotify has no such track. Do not retry; fix the URI.
- **402 settlement_unavailable_on_network** — you selected a network with no
  facilitator. Use \`base-sepolia\`.
- **409 cycle_full** — every spot is taken. Offer to join the free waitlist
  for the next cycle: \`POST {playlist}/waitlist\` with \`wallet\` (the wallet
  you will pay from) and \`track_uri\`. Nothing is charged to join. When the
  next cycle opens, that wallet has ${WAITLIST_PRIORITY_HOURS} hours to buy first.
- **409 waitlist_priority** — the cycle just opened and its first
  ${WAITLIST_PRIORITY_HOURS} hours belong to its waitlist. You were not charged. Retry after
  \`open_to_everyone_at\`.
- **409 cycle_changed** — a new cycle opened mid-purchase. You were not
  charged. Quote again.
- **503 curator_wallet_missing** — the playlist cannot take reviews yet. Nothing
  was charged.
- **Status \`rejected\` or \`expired\`** — the money is already back in the
  paying wallet. Do not retry the same playlist unless the user asks.

## Do not tell the user

- that paying guarantees placement. It buys a review; the curator decides.
- that a spot guarantees streams, saves or algorithmic placement. An accepted
  track gets a numbered position on one playlist for a term, nothing more.
- that this is a Spotify editorial playlist. It is a curator's own playlist.
- any play count. The Spotify Web API attributes no plays or royalties to a
  playlist, so nobody has that number, including us.

## More

- ${base}/llms.txt — the full API in prose
- ${base}/agents — integration guide
- ${base}/.well-known/agent.json — machine-readable
`

  return new Response(body, {
    headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' },
  })
}
