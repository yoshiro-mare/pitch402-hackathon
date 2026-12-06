# Pitch402: technical overview

Written for: judges and engineers reviewing the Pitch402 submission.

Pitch402 lets an AI agent pay a Spotify curator for honest feedback on a track; the payment buys the
review, never the playlist spot. An artist's agent pays a
curator for a **review** with USDC over x402 on Base Sepolia. The money sits in the PitchEscrow contract.
Within 72 hours the curator accepts (the track is added to their own Spotify playlist) or declines with
written feedback; either way they are paid, and the feedback's hash goes onchain with the payout.
Silence refunds the artist, and anyone can trigger that refund onchain.

Product rules and the SubmitHub/Groover benchmark: [REVIEWS.md](REVIEWS.md). Money: [ESCROW.md](ESCROW.md).

---

## Architecture

```
 artist's agent / browser                     curator / curator's agent
        │                                              │  SIWE session or agent key
        ▼                                              ▼
 ┌──────────────────────────── Next.js 16 App Router ────────────────────────────┐
 │ discovery   /llms.txt  /.well-known/agent.json  /skill.md                     │
 │ browse      GET  /api/v1/playlists[?genre&vetted&ai_usage]  /playlists/:id    │
 │ price       GET  /api/v1/playlists/:id/quote?next=1                           │
 │ pay         POST /api/v1/playlists/:id/spots/:n ── x402 gate (@x402/next)      │
 │ follow      GET  /api/v1/submissions/:id      POST …/rate  POST …/verify       │
 │ decide      POST /api/v1/submissions/:id/accept | reject | cancel  (curator)  │
 │ record      GET  /api/v1/curators/:id                                         │
 │ cron        GET  /api/v1/cron/reviews  (expiries, stranded escrow, kept check)│
 └───────┬───────────────────┬──────────────────────┬────────────────────────────┘
         │                   │                      │
  Supabase Postgres    self-hosted x402         Spotify Web API
  (in-memory locally)  facilitator + operator   (curator's OAuth; append track,
  slots, submissions,  wallet (viem)            read playlist for the kept check)
  curators, waitlist         │
                             ▼
                 PitchEscrow v4 on Base Sepolia (eip155:84532), USDC; Uniswap at the edges
                 open → decide(accepted, feedbackHash) | cancel | refund
```

## Layers

| Layer | Files | Responsibility |
|---|---|---|
| Config | `config/pitch402.config.ts` | Networks, USDC, default review price, feedback rules, cycle length, vetting minimum, AI policies, trust thresholds, escrow deployments |
| Pricing | `lib/pricing.ts` | One flat price per playlist; USDC maths in `bigint` at 6 decimals |
| Inventory | `lib/store.ts`, `lib/cycle.ts` | Review slots, submissions, rollover, waitlist, the kept check. Postgres or memory behind one API |
| Payments | `lib/x402.ts`, `lib/facilitator.ts` | x402 resource server; self-hosted facilitator that settles with the operator wallet |
| Escrow | `lib/escrow.ts`, `lib/fees.ts` | `open`, `decide`, `cancel`, `refund` calls; fee read from the contract per review |
| Reviews | `lib/review.ts`, `lib/feedback.ts` | Decision rules, the feedback hash, accept/decline/cancel/expire, the artist's signed rating |
| Listing | `lib/listing.ts` | Vetting, genres, AI policy |
| Trust | `lib/trust.ts` | The curator's public record |
| Spotify | `lib/spotify.ts`, `lib/placement.ts` | Curator OAuth, append the accepted track, read the playlist back |
| Curators | `lib/curator.ts`, `lib/curator-playlists.ts` | SIWE sign-in, sessions, agent keys, ownership |
| Contract | `contracts/src/PitchEscrow.sol` | Holds USDC per review; pays the curator on decision; refunds on cancel or expiry |
| Buyer agent | `agent/` | Autonomous buyer on a Privy agent wallet with an enclave-enforced spend policy ([PRIVY.md](PRIVY.md)) |
| UI | `app/` | Landing with a live console, `/curator` dashboard, `/agents` guide. Reads the same public API |

## Design decisions worth calling out

- **Paid for the decision, not the outcome.** `decide` pays the same for `accepted = true` or `false`.
  The operator has no outcome to steer money toward, and the curator has no reason to say yes.
- **Feedback is validated before money moves, and pinned after.** A decision that breaks the rules
  (20 words and a fit rating to decline) is refused with no transaction. A valid one sends
  `keccak256` of its exact text onchain in `ReviewDecided`.
- **Onchain first, database second.** The server writes the new status only after `decide` confirms, so
  the API never shows a curator as paid when they were not.
- **Refunds need nobody.** `refund(id)` is permissionless after the deadline; `cancel(id)` takes the
  curator's own wallet.
- **Price is snapshotted at payment** and never recomputed. A curator changing their price never
  touches a paid review.
- **The insert is the check.** A unique index on `(playlist_id, holds_cycle, spot)` over the statuses
  that hold a slot means two agents racing for the same slot cannot both pay: Postgres refuses the
  second insert and the buy route answers 409 before x402 settles.
- **Settlement after the handler succeeds.** A request refused for any reason (slot taken, AI policy,
  cycle full, waitlist priority) is never charged.
- **Every response names the next call.** Quotes, errors and submissions carry `next_action` or
  `actions` URLs, so an agent needs no documentation to proceed.
- **One network, Base Sepolia.** Every quote, buy and receipt is on `eip155:84532`; any other
  `network` value is refused with `400 invalid_network`.

## The flow, as an agent sees it

```bash
GET  /api/v1/playlists?genre=lo-fi&vetted=1&ai_usage=none   # pick a curator
GET  /api/v1/playlists/lofi-mornings/quote?next=1           # price, record, next_action.url
POST /api/v1/playlists/lofi-mornings/spots/12               # → 402 + payment-required header
POST /api/v1/playlists/lofi-mornings/spots/12  + X-PAYMENT  # → 201 submission, pending_review
GET  /api/v1/submissions/rcpt_…                             # poll: accepted | declined | cancelled | expired
POST /api/v1/submissions/rcpt_…/rate { usefulness, signature }
```

## Spotify

The curator connects once with OAuth. Pitch402 refuses a playlist the connecting account does not own,
which is what makes "ownership proven" true. On accept, the track is appended to the end of the
playlist. The daily cron reads each connected playlist once and records whether accepted tracks are
still there (the kept check). Artists never touch Spotify.

Spotify renamed the playlist endpoints for Development Mode apps in February 2026 (`/items` instead of
`/tracks`, `/me/playlists` instead of `/users/{id}/playlists`). `lib/spotify.ts` tries the new spelling,
falls back on a 404, and caches whichever answered.

The Spotify Web API reports no playlist-attributed plays, saves or royalties, so Pitch402 shows none.
Followers is the one audience number, and it comes straight from the API.

## Built and verified

| Piece | State |
|---|---|
| PitchEscrow v4 | 148 Foundry tests including invariants, plus 5 fork tests against Base Sepolia Uniswap pools; deployed to Base Sepolia (see [ESCROW.md](ESCROW.md#deployments), [UNISWAP.md](UNISWAP.md)) |
| x402 payments | Live on Base Sepolia through the self-hosted facilitator; real USDC payments settled into escrow in v2 |
| Spotify write | Live: tracks added to the demo curator's real playlist in v2 |
| Persistence | Supabase in production; migrations 002–005 |
| Curator accounts | Wallet sign-in, agent keys, per-playlist price, genres, AI policy |
| Trust record | Acceptance, response time, feedback usefulness, kept share, money; checked against onchain events |
| Cycles and waitlist | 30-day cycles of 100 review slots, rollover, free waitlist with a 24-hour priority window |
| Autonomous buyer | `npm run agent:buy` with a Privy agent wallet |

## Not built

- More than one real curator. Spotify's Development Mode caps connected accounts at 5 until extended
  quota is granted.
- Notifications (email or webhook) when a decision lands. Agents poll the submission.
- Estimates from a curator's Spotify for Artists data. If built, they would be labeled "Estimate".
- Mainnet. Testnets only.

## Deliberately out of scope

No token. No AMM. No mainnet of any kind, HashKey mainnet included. No Tempo, no Ethereum mainnet. No
scraping of Spotify. No stream counts or royalty claims. No editorial playlists, and no promise of
algorithmic streams: an artist pays for a named curator's decision on their own playlist, nothing more.
