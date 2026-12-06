import { type NextRequest } from 'next/server'
import { baseUrl } from '@/lib/http'
import {
  COMPLAINTS,
  CYCLE_DAYS,
  DEFAULT_REVIEW_PRICE,
  FEEDBACK_RULES,
  KEPT_AFTER_DAYS,
  REVIEW_WINDOW_HOURS,
  SPOTS_PER_CYCLE,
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
 * Served rather than committed so the rules in it are the rules the API
 * enforces, always.
 */
export async function GET(req: NextRequest) {
  const base = baseUrl(req)

  const body = `---
name: pitch402-buy
description: Pitch a song to a curator's Spotify playlist by paying for a review with USDC over x402. The curator accepts (the track is added to their playlist) or declines with written feedback. Use when asked to pitch a song to a playlist or submit a track to a curator. Requires a wallet with USDC on Base Sepolia.
---

# Pitching a track on Pitch402

Pitch402 sells **reviews** from curators who own Spotify playlists. **Paying buys
a decision with feedback, not a placement.** The USDC is held in the PitchEscrow
contract. Within ${REVIEW_WINDOW_HOURS} hours the curator either:

- **accepts**, with a short note: the track is added to their own playlist, or
- **declines**, with at least ${FEEDBACK_RULES.declineMinWords} words of feedback and a fit rating from 1 to 5.

The curator is paid the same either way. If they make no decision within ${REVIEW_WINDOW_HOURS}
hours, or pass without reviewing, the wallet that paid is refunded in full.

There is **no account, no API key and no signup**. You need a wallet that can sign
EIP-712 and holds USDC on Base Sepolia. No ETH is needed: the buyer signs an
authorization and the server's facilitator pays the gas.

Base URL: ${base}

## 1. Pick curators

\`\`\`
GET ${base}/api/v1/playlists?genre=<genre>&vetted=1&ai_usage=<none|assisted|generated>
\`\`\`

For each candidate, read the quote (step 2). Tell the user, for each curator:
the price, the genres, the follower count, and \`curator_trust\`: accepted and
declined counts, and once \`label\` is \`established\`, the acceptance rate, median
response time, how useful artists rated the feedback, and the share of accepted
tracks still on the playlist ${KEPT_AFTER_DAYS} days later. If \`label\` is \`new\`, say there
is little history. Never present the record as a promise of acceptance.

## 2. Quote, and confirm the track

\`\`\`
GET ${base}/api/v1/playlists/{playlist}/quote?next=1&track_uri=<url-or-uri>
\`\`\`

Read back the title and artist so you know the URI is the song the user meant.
**Never assume a price**: each curator sets one flat review price (default
${DEFAULT_REVIEW_PRICE} USDC) and can change it; the quote is the authority. Tell the user the price
before paying.

Check \`ai_policy\`. If the user's track was made with AI, say how
(\`assisted\` or \`generated\`) and do not pitch it to a playlist whose policy
excludes it. Never misstate AI use to get past a policy.

To pay in ETH, add \`&pay_with=ETH&payer=<wallet>\` to the quote.
\`payment.funding.transaction\` is a Uniswap swap (to the Universal Router on Base
Sepolia) that delivers exactly the price in USDC to that wallet, whatever USDC it
already holds. Send it, wait for the receipt, then pay. Tell the user the ETH
amount before swapping. After paying, \`POST {submission_url}/funding\` with
\`{"tx_hash":"0x<swap>"}\` so the receipt shows it was paid with ETH.

## 3. Pay

\`\`\`
POST {next_action.url from the quote}
Body: {"track_uri": "spotify:track:<id>", "ai_usage": "none|assisted|generated"}
\`\`\`

With no payment attached this returns **HTTP 402** with x402 payment
requirements in the \`payment-required\` header. Its \`payTo\` is the escrow
contract. Sign an EIP-3009 \`transferWithAuthorization\` and retry with the
payment header. You get 201 and a **submission** in status \`pending_review\`
with a \`deadline\`.

- network: \`eip155:84532\` (Base Sepolia)
- asset: \`0x036CbD53842c5426634e7929541eC2318f3dCF7e\` (USDC, 6 decimals)

\`\`\`ts
// npm i viem @x402/fetch @x402/evm
import { privateKeyToAccount } from 'viem/accounts'
import { x402Client, wrapFetchWithPayment } from '@x402/fetch'
import { registerExactEvmScheme } from '@x402/evm/exact/client'

const account = privateKeyToAccount(process.env.BUYER_PRIVATE_KEY as \`0x\${string}\`)
const client = new x402Client()
// The client default cap is $1. Set it from the quoted price.
client.setSpendControls({ maxAmountPerPayment: '$<quoted price>' })
// Pin the chain, or the scheme will sign on whatever chain a server names.
registerExactEvmScheme(client, { signer: account, networks: ['eip155:84532'] })

const res = await wrapFetchWithPayment(fetch, client)('<next_action.url>', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ track_uri: '<uri>', ai_usage: 'none' }),
})
\`\`\`

## 4. After paying

Poll \`GET ${base}/api/v1/submissions/{id}\` (no more than every few minutes).
Lost the id? \`GET ${base}/api/v1/submissions?payer=<your wallet>\` lists every review that wallet paid for.
\`status\`:

- \`pending_review\`: waiting for the curator
- \`accepted\`: the curator said yes and was paid. \`decision.feedback\` is their
  note; \`spotify.status\` is \`placed\` once the track is on their playlist.
- \`declined\`: the curator said no and was paid. \`decision.feedback\` and
  \`decision.fit_rating\` are what the artist paid for: give them to the user in full.
- \`cancelled\`: the curator passed without reviewing; refunded in full
- \`expired\`: no decision by the deadline; refunded in full

The feedback is provably what the curator committed to when paid:
\`keccak256(utf8(decision.hash_preimage)) == decision.feedback_hash\`, and that
hash is in the \`ReviewDecided\` event of \`escrow.close_tx\`.

### Rate the feedback

Once decided, rate how useful the feedback was, 1 to 5. Ask the user, or judge
it yourself if they delegated that to you. Sign
\`decision.rate.message\` (with \`<usefulness>\` filled in) using personal_sign
from the wallet that paid, then:

\`\`\`
POST ${base}/api/v1/submissions/{id}/rate
{"usefulness": 4, "signature": "0x…"}
\`\`\`

Ratings feed every curator's public record, so other artists know whose
feedback is worth paying for.

### Report a bad review

If the feedback is copy-pasted, shows the curator did not listen, is about
another track, or is abusive, the paying wallet can report it once, within
${COMPLAINTS.windowDays} days of the decision. A "no" you disagree with is not a valid
complaint: you paid for an honest answer, not a yes. Sign
\`decision.complain.message\` (with \`<reason>\` filled in) and send:

\`\`\`
POST ${base}/api/v1/submissions/{id}/complain
{"reason": "copy_paste", "details": "optional, what is wrong", "signature": "0x…"}
\`\`\`

Pitch402 rules on it. Upheld: the price comes back to the paying wallet from
Pitch402's fee revenue, onchain, and the complaint goes on the curator's record.

Your refund does not depend on Pitch402: after the deadline anyone can call
\`refund(review_id)\` on the escrow contract.

## Report back

- the curator, the price paid (held in escrow), the submission URL and deadline
- once decided: accept or decline, the full feedback, and the fit rating
- the payment transaction, at https://sepolia.basescan.org/tx/<hash>

## Failure modes worth handling

- **400 ai_usage_required / ai_policy_mismatch**: the playlist's AI policy. Nothing was charged.
- **400 track_not_found**: Spotify has no such track. Fix the URI; do not retry.
- **409 spot_taken**: another buyer took that slot. Every slot costs the same; quote \`?next=1\` again.
- **409 cycle_full**: all ${SPOTS_PER_CYCLE} review slots of this ${CYCLE_DAYS}-day cycle are taken. Offer the free
  waitlist: \`POST {playlist}/waitlist\` with \`wallet\` and \`track_uri\`. That wallet
  gets the first ${WAITLIST_PRIORITY_HOURS} hours of the next cycle.
- **409 waitlist_priority**: the first ${WAITLIST_PRIORITY_HOURS} hours of a new cycle belong to its
  waitlist. You were not charged. Retry after \`open_to_everyone_at\`.
- **409 cycle_changed**: a new cycle opened mid-purchase. Not charged. Quote again.
- **402 settlement_unavailable_on_network**: use \`base-sepolia\`.
- **503 curator_wallet_missing**: the playlist cannot take reviews yet. Not charged.

## Do not tell the user

- that paying guarantees placement. It buys a decision with feedback.
- that an accepted track gets streams, saves or algorithmic placement, or stays
  on the playlist for any set time. How long it stays is the curator's choice.
- that this is a Spotify editorial playlist. It is a curator's own playlist.
- any play count. The Spotify Web API attributes no plays to a playlist, so
  nobody has that number, including us.

## More

- ${base}/llms.txt: the full API in prose
- ${base}/agents: integration guide
- ${base}/.well-known/agent.json: machine-readable
`

  return new Response(body, {
    headers: { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' },
  })
}
