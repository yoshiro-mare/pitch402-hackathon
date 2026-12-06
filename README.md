# Pitch402

[![CI](https://github.com/yoshiro-mare/pitch402-hackathon/actions/workflows/ci.yml/badge.svg)](https://github.com/yoshiro-mare/pitch402-hackathon/actions/workflows/ci.yml)

**Pay a Spotify curator for honest feedback on your track, and let your AI agent do it on its own. If the
curator likes it, they add it to their playlist. The payment buys the feedback, never the playlist spot.**

Live on Base Sepolia: <https://pitch402-hackathon.vercel.app> · for agents:
[`/llms.txt`](https://pitch402-hackathon.vercel.app/llms.txt) ·
[`/.well-known/agent.json`](https://pitch402-hackathon.vercel.app/.well-known/agent.json) ·
[`/skill.md`](https://pitch402-hackathon.vercel.app/skill.md)

---

## How it works

1. **Pick a curator.** Every playlist shows its genres, its rule on AI-made music, whether the curator
   proved they own the Spotify playlist, its follower count, and the curator's public record.
2. **Pay for a review.** One flat USDC price, set by the curator (default 2). The artist's agent pays
   over [x402](https://x402.org), the HTTP 402 payment protocol, with no account and no Spotify login.
   The money is held in the [PitchEscrow](docs/ESCROW.md) contract.
3. **The curator decides within 72 hours:**
   - **Accept**, with a note. The track is added to the curator's own Spotify playlist automatically.
   - **Decline**, with at least 20 words of feedback and a 1–5 fit rating.

   **The curator is paid the same either way** (the price minus a 10% fee, fixed onchain), so saying
   yes is never the way to get paid.
4. **Silence refunds.** No decision by the deadline, or the curator passing without reviewing, returns
   the full amount to the paying wallet. After the deadline anyone can call `refund` on the contract,
   so the refund never depends on Pitch402.
5. **Proof and a record.** The feedback's hash goes onchain with the payout, so it cannot be edited
   later. The artist rates the feedback with a signature from the paying wallet. Pitch402 checks daily
   whether accepted tracks stay on the playlist. All of it feeds the curator's public record.

You pay for a decision, not a placement. That is the model SubmitHub and Groover run, and the one
Spotify's rules allow. Pitch402 adds what those services cannot: USDC refunds that need no platform,
feedback that is provably unedited, a curator record anyone can check onchain, and an API an agent can
drive end to end. The benchmark and the rules are in [docs/REVIEWS.md](docs/REVIEWS.md).

## Who it is for

**Artists and the agents working for them.** Independent artists, and more and more AI agents acting
for them, have a funded wallet and a goal (get this track heard by the right curator) but every pitching
service assumes a human with a credit card and a form. Pitch402 is a priced, machine-readable inventory
of reviews an agent can buy, read and rate on its own.

**Curators with a real audience.** A curator gets paid for their time and judgment, not for saying yes,
keeps full control of their own playlist, and builds a record that shows artists they are worth paying.
They sign in with their wallet, set a price, and can hand the queue to their own agent with an API key.

## Why it matters for agent markets

x402 is usually shown as agents paying for APIs. Pitch402 is an agent paying a **person** for judgment,
which needs four things a credit marketplace cannot give it:

1. **No account to open.** Price, payment and receipt are one HTTP exchange (a 402, a signed USDC
   payment, a JSON receipt). No signup, card, inbox or credits.
2. **Proof of what it bought.** An agent spending someone else's money has to show the result. The
   decision's hash is in the payout transaction, and the receipt links to it.
3. **Refunds without trust.** If the curator stays silent for 72 hours, anyone can call `refund` on the
   contract. The agent never has to ask Pitch402.
4. **Choice by data.** Price, genres, AI policy, acceptance rate, response time and feedback ratings come
   from one call, so an agent compares curators the way it compares APIs.

The same pattern (escrow, a deadline, a hashed written decision, a signed rating) fits any paid human
review an agent might buy.

## Uniswap integration

Pitch402 prices and escrows every review in USDC. Uniswap sits at both edges, so neither side has to
hold USDC: an agent holding ETH can still pay, and a curator can be paid in ETH or WETH. Full design and
evidence: [docs/UNISWAP.md](docs/UNISWAP.md). Feedback to Uniswap: [FEEDBACK.md](FEEDBACK.md).

| What | Where |
|---|---|
| Curator payout swap, onchain: `decideWithSwap` checks outcomes, not calldata (USDC spent ≤ share, curator got ≥ `minOut`, held funds untouched, approvals reset), and pays USDC on any failure | [contracts/src/PitchEscrow.sol:240](contracts/src/PitchEscrow.sol#L240) (`decideWithSwap`), [:279](contracts/src/PitchEscrow.sol#L279) (`executePayoutSwap`, checks at [:309](contracts/src/PitchEscrow.sol#L309), [:315](contracts/src/PitchEscrow.sol#L315), [:318](contracts/src/PitchEscrow.sol#L318)) |
| Deployed v4, Base Sepolia, with Universal Router 2.1.2 and Permit2 | [`0x2997…5997`](https://sepolia.basescan.org/address/0x299746f107AB720EF2409fD413AC349Bf9D65997) |
| Fork tests against real Base Sepolia pools: curator paid in native ETH through Universal Router, in WETH through SwapRouter02, fallback when the minimum is not met | [contracts/test/PitchEscrow.fork.t.sol:148](contracts/test/PitchEscrow.fork.t.sol#L148), [:175](contracts/test/PitchEscrow.fork.t.sol#L175), [:211](contracts/test/PitchEscrow.fork.t.sol#L211) |
| Uniswap Trading API client: `EXACT_OUTPUT` quote, `/swap`, router address check, `x-agent-info` | [lib/uniswap.ts:138](lib/uniswap.ts#L138) (`fundingPlan`), [:214](lib/uniswap.ts#L214) (`tradingApiFunding`) |
| Universal Router calldata from QuoterV2, for funding (`WRAP_ETH`, `V3_SWAP_EXACT_OUT`, `UNWRAP_WETH`) and payouts (`V3_SWAP_EXACT_IN`, `UNWRAP_WETH`) | [lib/uniswap-router.ts:58](lib/uniswap-router.ts#L58), [:96](lib/uniswap-router.ts#L96) |
| Quote with `?pay_with=ETH&payer=0x…` returns the swap | [app/api/v1/playlists/[id]/quote/route.ts:229](app/api/v1/playlists/%5Bid%5D/quote/route.ts#L229) |
| Decision pays the curator in their token | [lib/review.ts:231](lib/review.ts#L231), [:271](lib/review.ts#L271) (`planPayout`), [lib/escrow.ts:310](lib/escrow.ts#L310) |
| Agent swaps, then pays the 402, with its wallet policy limited to the Universal Router | [agent/buy-spot.ts:150](agent/buy-spot.ts#L150), [agent/allow-uniswap.ts](agent/allow-uniswap.ts) |

Run live on the production site, Base Sepolia, 2026-12-05 (details in the
[CHANGELOG](CHANGELOG.md#uniswap-end-to-end-on-production)):

| What happened | Transaction |
|---|---|
| A wallet holding only ETH swapped on Uniswap into exactly 2.000000 USDC, the review price | [swap](https://sepolia.basescan.org/tx/0xf45992b99252cb5c5759ed8eb3e012ca2069a6887b2ce93e91646f35cee0d3ff) |
| It then paid for the review with that USDC through x402 | [payment](https://sepolia.basescan.org/tx/0xbddadc1d94b807bbcb29ebcb74a9c16c0996e535c5f4706e22ff4e79571884b1) |
| Curator accepted: the 1.8 USDC share was paid as 0.000551 ETH in the same transaction as the decision; the 0.2 USDC fee stayed USDC | [accept](https://sepolia.basescan.org/tx/0x67f62b26d378638feb5bcbab0fb62df8cc1680a3d31edc522e7a66f854442171) |
| Curator declined the ETH-funded review with feedback, and was paid in ETH the same way | [decline](https://sepolia.basescan.org/tx/0x2ffc3b754ceccc22e8f348cde474bf57983afe69ab8df7720f3b98f9c69c16a2) |

## What changed in v3

The first two versions sold placements: v1 sold numbered playlist spots outright, and v2 paid the curator
only when an accepted track was verified on the playlist. Both paid for an outcome, which is what
Spotify forbids, and v2 meant a "no" cost the curator their fee. v3 (2026-12-05) pays for the decision.
Spots became review slots, tiered prices became one flat price, and declines must carry feedback. Every
change and its reason is in [CHANGELOG.md](CHANGELOG.md).

---

## Run it locally

Requires **Node 20 or newer** (built and tested on Node 24).

```bash
nvm use 24
npm install
npm run dev
```

Open <http://localhost:3000>. With no environment set, everything runs in memory: you can browse,
quote, and see the x402 payment challenge. To take real payments you need the escrow contract, a
funded operator wallet and, for multi-instance hosting, Supabase.

### Environment

Copy [.env.example](.env.example) to `.env.local`. **Never commit it; never put a private key in git.**
The main values:

| Variable | What |
|---|---|
| `PITCH402_ESCROW_ADDRESS` | The PitchEscrow v4 contract on Base Sepolia (`0x299746f107AB720EF2409fD413AC349Bf9D65997`). Buyers pay this address |
| `ESCROW_OPERATOR_PRIVATE_KEY` | The operator key that opens reviews and submits decisions. Server only |
| `X402_FACILITATOR=self` | Settle x402 payments in-process with the operator wallet (see [ESCROW.md](docs/ESCROW.md#settlement)) |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Persistence. Required on Vercel |
| `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `SPOTIFY_REDIRECT_URI` | So accepted tracks reach the curator's playlist |
| `PITCH402_BASE_URL` | Absolute origin used in links |
| `PITCH402_MIN_FOLLOWERS` | Vetting label threshold, default 100 |
| `PRIVY_APP_ID`, `PRIVY_APP_SECRET` | Only for the autonomous buyer in `agent/` ([PRIVY.md](docs/PRIVY.md)) |
| `UNISWAP_API_KEY` | Optional. Server-side key for the Uniswap Trading API; without it, swaps are built from Uniswap's onchain contracts ([UNISWAP.md](docs/UNISWAP.md)) |
| `UNISWAP_SLIPPAGE_PERCENT` | Slippage allowed on swaps, default 2 |
| `PITCH402_AGENT_MAX_SWAP_ETH` | Most ETH the buyer agent may swap per review, default 0.01 |

### Database

Run [supabase/schema.sql](supabase/schema.sql) once in the Supabase SQL editor, then every file in
[supabase/migrations/](supabase/migrations) in order. v3 needs
[005_pay_for_decision.sql](supabase/migrations/005_pay_for_decision.sql).

Without Supabase, a quote and a buy can land on different Vercel instances and disagree. With it, the
database enforces one buyer per review slot (a unique index), so two agents racing for the same slot
cannot both pay: the loser gets a 409 before x402 settles.

### Spotify (curator, once)

Create an app at <https://developer.spotify.com/dashboard>, tick **Web API**, and register
`<origin>/api/v1/curator/spotify/callback` as a redirect URI (locally `http://127.0.0.1:3000/…`;
Spotify rejects `localhost`). The curator then connects from the dashboard at `/curator`. Pitch402
refuses a playlist the connecting account does not own, and that check is what makes a curator
"ownership proven".

A new Spotify app is in Development Mode: the owner needs Premium and at most 5 Spotify accounts can
connect. More curators need Spotify's extended quota.

### Deploy the contract

```bash
cd contracts && ./install-deps.sh && forge test
forge script script/Deploy.s.sol --rpc-url base_sepolia --broadcast
```

with `DEPLOYER_PRIVATE_KEY`, `ESCROW_OWNER` and `ESCROW_OPERATOR` in the environment. Base Sepolia only.
Details in [docs/ESCROW.md](docs/ESCROW.md#deployments).

---

## Try it (two minutes)

```bash
BASE=https://pitch402-hackathon.vercel.app

# 1. Find a curator: genres, AI policy, vetting, record
curl -s "$BASE/api/v1/playlists?vetted=0" | jq '.playlists[] | {id, genres, ai_policy, vetting}'

# 2. Quote one review. next_action.url is where to pay
curl -s "$BASE/api/v1/playlists/demo/quote?next=1" | jq '{price, review, curator_trust, next_action}'

# 3. Ask to buy without paying: HTTP 402 with the x402 requirements (payTo = the escrow contract)
curl -si -X POST "$BASE/api/v1/playlists/demo/spots/1" -H 'content-type: application/json' \
  -d '{"track_uri":"spotify:track:4cOdK2wGLETKBW3PvgPWqT","ai_usage":"none"}' | head -20

# 4. Pay for real with the autonomous buyer (Privy agent wallet, testnet USDC)
npm run agent:buy

# 5. Pay in ETH? The quote carries a ready Uniswap swap for exactly the price in USDC
curl -s "$BASE/api/v1/playlists/demo/quote?next=1&pay_with=ETH&payer=0xYourWallet" | jq '.payment.funding'
npm run agent:allow-uniswap          # once: let the agent wallet call the Universal Router
npm run agent:buy -- --pay-with ETH  # swaps ETH for the price, then pays the 402
```

Then sign in at `/curator` as the playlist's curator, accept with a note or decline with feedback, and
open the submission URL the buyer printed: it shows the decision, the feedback hash and its payout
transaction.

## API

| Endpoint | Purpose |
|---|---|
| `GET /api/v1/playlists?genre=&vetted=1&ai_usage=` | Find curators |
| `GET /api/v1/playlists/:id` | Playlist, price, genres, AI policy, vetting, curator record, cycle |
| `GET /api/v1/playlists/:id/quote?next=1` | Price of one review and where to pay |
| `POST /api/v1/playlists/:id/spots/:n` | Buy a review, x402 gated. Body `{ track_uri, ai_usage }` |
| `GET /api/v1/submissions?payer=0x…` | Every review a wallet paid for, newest first: how an artist or agent follows all its pitches |
| `GET /api/v1/submissions/:id` | Status, decision, feedback hash, escrow transactions, Spotify write, kept check |
| `POST /api/v1/submissions/:id/funding` | After paying with ETH: records the Uniswap swap, checked onchain, so the receipt shows it |
| `POST /api/v1/submissions/:id/rate` | The paying wallet rates the feedback, signed |
| `POST /api/v1/submissions/:id/accept`, `/reject`, `/cancel` | Curator only |
| `GET /api/v1/curators/:id` | A curator's public record, each review linked onchain |
| `POST /api/v1/playlists/:id/waitlist` | Free waitlist when a cycle's 100 review slots are taken |
| `GET /.well-known/agent.json`, `/llms.txt`, `/skill.md` | Discovery for agents |

Curator endpoints and sign-in: [docs/CURATORS.md](docs/CURATORS.md). Cycles and the waitlist:
[docs/CYCLES.md](docs/CYCLES.md). Trust record: [docs/TRUST.md](docs/TRUST.md). Architecture:
[docs/TECH.md](docs/TECH.md).

## Networks

| Network | CAIP-2 | Asset | Settlement |
|---|---|---|---|
| **Base Sepolia** (default) | `eip155:84532` | USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, verified onchain | Live |

No mainnet. No token.

## Tests

[CI](.github/workflows/ci.yml) runs on every push and pull request, with no secrets and no real chain.

| Suite | What it proves | Run |
|---|---|---|
| Contracts | 148 unit, fuzz and invariant tests for PitchEscrow: decide pays either way, cancel and refund, deadlines, fee math, access control, Uniswap payouts against misbehaving routers, the contract never pays out more than it holds. Plus 5 fork tests against Base Sepolia's real Uniswap pools (need `BASE_SEPOLIA_RPC_URL`) | `npm run test:contracts` |
| Typecheck and build | The app compiles and builds | `npx tsc --noEmit && npx next build` |
| Feedback | Decision rules (20-word declines, fit ratings), the feedback hash, and the signed rating message | `npm run test:feedback` |
| Trust | Counting rules, thresholds, feedback average, kept share, and that money always balances | `npm run test:trust` |
| Cycles | Rollover (only pending reviews carry), the kept check, waitlist and priority, the buy, quote and waitlist routes on a full cycle | `npm run test:cycles` |
| Public API | Discovery, flat quotes, refusals before payment, the x402 challenge charging exactly the quote | `npm run test:api` against a running app |
| Curator API | Wallet sign-in, forgery refusals, ownership, price, genre and AI-policy edits, agent key limits | `npm run test:curator` against a running app |

## Honest limits

- **One real curator so far.** The flow has run end to end on Base Sepolia with real USDC, real escrow
  and real Spotify writes, but the demo playlist belongs to the project. Recruiting curators is the next
  step, and Spotify's Development Mode caps connected curators at 5 until extended quota is granted.
- **Testnet only.** Base Sepolia USDC.
- **Uniswap on testnet is thin.** Swaps use the one Base Sepolia pool with real depth (v3 USDC/WETH
  0.3%), and only ETH and WETH are offered. Uniswap's Trading API did not route Base Sepolia when we
  built this, so the swaps are built from Uniswap's onchain contracts instead
  ([FEEDBACK.md](FEEDBACK.md)). The operator builds the payout swap, but the contract checks the result
  and pays USDC if the curator would get less than the quoted minimum.
- **The operator key is trusted** to allocate payments and submit decisions. The contract limits what it
  can do: it cannot pay anyone but the named curator, cannot pay after the deadline, and cannot block a
  refund. See [ESCROW.md](docs/ESCROW.md#trust-model).
- **Response times, ratings and the kept check are Pitch402 records**, linked per review to onchain
  transactions; the money and the decision itself are onchain.
- **No stream counts, ever.** The Spotify Web API reports no playlist-attributed plays or royalties.
  Followers is the only audience number shown. We do not claim editorial playlists or promise
  algorithmic streams.
- **The kept check is daily** (Vercel Hobby cron), so a removal and re-add within a day can be missed.
