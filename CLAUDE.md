# Pitch402

Agent-native paid feedback from Spotify curators on Base + x402. The payment buys the review,
never the playlist spot; if the curator likes the track, they add it to their playlist.
Hackathon project in AEG_HACKATHON.

## Product
Pay-for-review (v3, 2026-12-05; see docs/REVIEWS.md and CHANGELOG.md).
An artist or agent pays a curator ONE flat USDC price for a review, via x402.
USDC is held in PitchEscrow v3. Within 72h the curator decides:
- accept with a note (>= 3 words): curator paid, track auto-added to the curator's own Spotify playlist
- decline with feedback (>= 20 words) + fit rating 1-5: curator paid the same
Curator is paid either way (price minus 10% fee, snapshotted onchain). Never pay only for a yes.
Cancel (curator passes) or no decision by the deadline: full refund to the paying wallet.
keccak256 of the decision text goes onchain in ReviewDecided.
The paying wallet rates feedback usefulness 1-5 with a signature; ratings feed curator stats.
Near-duplicate feedback (Jaccard of word 3-grams >= 0.8, 20+ words) is refused before payment.
The paying wallet may file one signed complaint within 7 days (copy_paste | did_not_listen |
off_topic | abusive); disagreeing with a decision is never a valid reason. The operator rules;
upheld = Pitch402 refunds from its fees, refund tx verified onchain. 3 upheld in 90 days suspends selling.

Price: flat per playlist, default 2 USDC, curator-editable. No tiers, no term multipliers.
Price is snapshotted at payment. Never reprice a paid review.
A cycle is 30 days with 100 review slots. A slot number is an id, not a playlist position.
Only "cycle" is sold; 3m/1y return term_not_offered.
When 100 slots are taken, close buys and open the free next-cycle waitlist.
Only pending_review carries into the next cycle.
Curators set genres (<= 5) and an AI policy (open|disclosed|no_generated|no_ai); buys send ai_usage.
Vetting is a label, not a block: ownership proven via Spotify connect, followers vs 100 minimum.
Pitch402 never removes v3 accepted tracks; the daily kept check only records whether they stayed 7 days.
Legacy statuses (v2 placed/rejected/completed, v1 legacy) are history; keep them readable.

## Agent-first API (source of truth)
- GET /api/v1/playlists
- GET /api/v1/playlists/:id
- GET /api/v1/playlists/:id/quote?spot=N or ?next=1
- POST /api/v1/playlists/:id/spots/:n   (x402 gated)
- GET /api/v1/submissions?payer=0x…   (every review a wallet paid for)
- GET /api/v1/submissions/:id   (receipts/:id is an alias)
- POST /api/v1/submissions/:id/accept | reject | cancel   (curator)
- POST /api/v1/submissions/:id/funding   (record the Uniswap swap behind a pay-with-ETH payment; checked onchain)
- POST /api/v1/submissions/:id/rate   (paying wallet, signed)
- POST /api/v1/submissions/:id/complain   (paying wallet, signed, within 7 days)
- POST /api/v1/submissions/:id/complaint/resolve   (operator only)
- GET /api/v1/stats   (platform totals, v3 reviews)
- GET /api/v1/curators/:id
- GET /.well-known/agent.json
- GET /llms.txt

Artist never OAuths. Curator OAuths once to write to THEIR Spotify playlist.
We never claim Spotify editorial playlists.
We never invent stream counts. Spotify Web API has no playlist-attributed plays or royalties.
Dashboard shows: slot, amount paid, decision + feedback, added_at, kept status, playlist followers, receipt.
Estimates only if curator later uploads Spotify for Artists data, and must be labeled Estimate.

## Stack
- App: Next.js + TypeScript
- Payments: x402. One testnet: Base Sepolia. Never mainnet.

### Network (source of truth: config/pitch402.config.ts)
Base Sepolia, settlement live
- caip2 eip155:84532, chainId 84532
- USDC 0x036CbD53842c5426634e7929541eC2318f3dCF7e
  VERIFIED 2026-09-19 by eth_call on chain 84532: symbol() USDC, name() USDC,
  decimals() 6, EIP-712 version() 2, contract has code. Matches @x402/evm.
- facilitator https://x402.org/facilitator

HashKey Chain Testnet was removed on 2026-12-05 (never settled, unused).
?network=base-sepolia is accepted; any other value returns 400 invalid_network.
Receipts record the network.
- Contracts: Foundry, ONE contract (PitchEscrow) for review escrow. No token. No AMM.
- Spotify Web API: create/read/add items on curator-owned playlist only

## Build order
1. API + quote + real x402
2. Inventory rules + configurable tiers
3. Foundry contract
4. Minimal curator/artist UI
5. Spotify write
6. Agent script
7. README + docs/TECH.md for submission

## Do not
- Do not create a token
- Do not scrape Spotify
- Do not start on Base mainnet
- Do not use HashKey mainnet
- Do not claim any facilitator settles HashKey Chain Testnet
- Do not add Tempo. Do not add Ethereum mainnet
- Do not put private keys in git
- Do not promise guaranteed Spotify algorithm streams
- Do not sell guaranteed placement; sell a review
- Say "onchain" not "on-chain"

Before writing Solidity, read ethskills ship + security + testing + tools.
Before deploying, use Foundry forge test.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
