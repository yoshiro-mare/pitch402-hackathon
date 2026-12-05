# Curator trust signals

Written for: judges, reviewers, and developers of agents that pay Pitch402 curators.

An artist pays a curator for a review. Before paying, they should know how this curator has treated the
artists who paid before them. Every figure here comes from what Pitch402 records, and every review it
counts links to its escrow transactions, so anyone can check it.

## The decisions

| Question | Decision |
|---|---|
| Which signals? (step 5, 2026-12-04) | **Acceptance rate, response time and the money record.** |
| Added with pay-for-review (v3, 2026-12-05) | **Feedback usefulness** as rated by paying artists, and **kept share**: of the tracks a curator accepted, how many were still on the playlist 7 days later. Once the curator is paid either way, these show whether their yes and their no are worth paying for |
| Where do the numbers come from? | **Pitch402's database, with onchain proof.** Every counted review links to its escrow transactions; the profile names the contracts and events needed to recompute the money record |
| Small samples? | **Raw counts always; rates only with enough data.** Acceptance, response time and expiry share after 10 decided reviews; feedback average after 5 ratings; kept share after 5 accepted tracks with a result. Before that, a curator is labeled "New curator", so 1 out of 1 never reads as "100%" |
| Where is it shown? | **A public curator profile API, a compact block on playlist detail and quotes, and the curator's own dashboard** |

## What is counted

A review is counted if its payment settled. v1 paid placements (`legacy`, before escrow) are left out.

| Signal | Definition |
|---|---|
| `accepted` | v3 `accepted`, plus v2 `placed` and `completed` |
| `rejected` | v3 `declined` (the curator was paid) and v2 `rejected` (the artist was refunded) |
| `cancelled_by_curator` | The curator passed without reviewing; the artist was refunded. Not a decision |
| `expired_without_decision` | 72 hours passed with no decision; the artist was refunded. Not a decision |
| `in_progress` | `pending_review` |
| `decided` | accepted + rejected |
| `acceptance_rate` | accepted ÷ decided. `null` until 10 decided |
| `response.median_hours` | Median time from payment to the curator's decision. `null` until 10 decided |
| `response.expired_share` | expired ÷ (decided + expired). `null` until 10 decided |
| `feedback.average_usefulness` | Mean of the artists' 1–5 ratings, each signed by the paying wallet. `null` until 5 ratings |
| `kept.kept_share` | kept ÷ (kept + removed within 7 days), over accepted v3 tracks. `null` until 5 have a result. See [REVIEWS.md](REVIEWS.md#the-kept-check) |
| `money.reviewed` | USDC paid into escrow for counted reviews |
| `money.paid_to_curator` | USDC paid out for decisions, gross before the fee: every v3 accept and decline, plus v2 verified placements. `released` is the v2 name for the same figure |
| `money.refunded` | USDC returned in full to paying wallets: cancellations, expiries and v2 rejections |
| `money.held_in_escrow` | USDC in reviews still pending |
| `complaints.filed` / `upheld` / `dismissed` / `open` | Complaints from paying wallets about a review's quality, and Pitch402's ruling. See [REVIEWS.md](REVIEWS.md#bad-reviews-complaints) |
| `complaints.upheld_last_90_days`, `suspended` | Upheld complaints resolved in the last 90 days; 3 or more suspend selling |

`paid_to_curator + refunded + held_in_escrow = reviewed`, always.

Never shown: stream counts, saves or royalties. The Spotify Web API reports none for a playlist.

## Where it appears

| Surface | What |
|---|---|
| `GET /api/v1/curators/{id}` | Public. `{id}` is the curator account id (`cur_…`) or wallet. Full stats, playlists, the 25 most recent counted reviews (each with its fit rating, artist rating, `review_id`, escrow links and submission URL), and a `verify` block |
| `GET /api/v1/playlists/{id}` and `…/quote` | `curator_trust`: label, counts, rates (or `null`), feedback average, kept share, refunded USDC, a note and `profile_url`. A playlist with no curator account shows `label: "unclaimed"` |
| `GET /api/v1/curator/me` and `/curator` | `public_trust`: the curator sees exactly what artists see |
| `GET /api/v1/playlists/{id}` | `suspended`: `true` while the curator's selling is paused by upheld complaints |
| `GET /api/v1/stats` | Platform totals over v3 reviews: decided, accepted, declined, cancelled, expired, in progress; USDC paid to curators (after the fee), platform fees, refunded to artists (escrow refunds plus upheld complaints), held; median response hours; feedback ratings; complaints. The landing page's counters read this |

## Checking it onchain

The `verify` block lists every PitchEscrow deployment with the name of its paid and refunded events, and
the curator's `payout_wallets`.

To recompute: filter `ReviewOpened` by `curator` = each payout wallet on each contract, then match the
paid and refunded events by `id`. On v3 the paid event is `ReviewDecided`, which also carries `accepted`
and the feedback hash, so **the acceptance count is onchain too**, and each submission's
`decision.hash_preimage` hashes to its `feedbackHash`. On v1 and v2 the paid event is `ReviewReleased`.
Refund reason `0` meant rejected on v1 and v2 and means cancelled on v3; `1` is expired on all of them.
`review_id = keccak256(submission_id)`.

**Run on 2026-12-04 for the demo curator** (`0x6918…17B5`), across v1 and v2:

| | Onchain | Profile |
|---|---|---|
| Reviews | 8 opened, 8 USDC | 5 counted, 5 USDC |
| Paid to curator | 2, 2 USDC | 2 accepted, 2 USDC |
| Refunded | 6, 6 USDC | 3, 3 USDC |
| Still open | 0 | 0 |

Every review the profile counts matches its onchain events. The chain has three more refunded reviews
from step 1 test runs, which used the in-memory store and never had a database row.

## Limits

- **The database can show less than the chain, never more.** A review whose row was never written is
  missing from the profile. `scripts/reset-demo.mjs` never deletes reviewed rows and refuses to run while
  a review is pending.
- **Response time, ratings and the kept check are not onchain.** They come from Pitch402's records, linked
  per review to their transactions. Ratings are signed by the paying wallet, so they cannot be invented
  for a review that was not paid, but they are stored offchain.
- **Complaint rulings are a judgment by the operator**, not a contract rule. Every upheld one carries the
  refund transaction, so the money side is checkable; the reasoning is in `resolution_note`.
- **The kept check is daily**, so a track removed and put back within a day can go unnoticed.
- **Computed per request from the 500 most recent submissions.** Plenty at testnet scale; it would move
  to a materialized view before mainnet.
