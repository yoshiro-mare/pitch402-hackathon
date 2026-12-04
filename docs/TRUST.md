# Curator trust signals

Written for: judges, reviewers, and developers of agents that pay Pitch402 curators.

An artist pays a curator for a review. Before paying, they should know how this curator has treated
the artists who paid before them. Step 5 publishes that record. Every figure comes from what Pitch402
already records, and every review it counts links to its escrow transactions, so anyone can check it.

## The decisions

The project owner made these before building.

| Question | Decision |
|---|---|
| Which signals? | **Acceptance rate, response time and the money record.** Term keeping is not aggregated into a curator stat. Each submission still shows its own `term_status.removed_early_at` ([CYCLES.md](CYCLES.md)). |
| Where do the numbers come from? | **Pitch402's database, with onchain proof.** Every counted review links to its escrow transactions, and the profile names the contracts and events needed to recompute the money record. |
| Small samples? | **Raw counts always; rates only after 10 decided reviews.** Before that the curator is labeled "New curator", so 1 accepted out of 1 never reads as "100%". |
| Where is it shown? | **A public curator profile API, a compact block on playlist detail and quotes, and the curator's own dashboard.** |

## What is counted

A review is counted if its payment settled. v1 paid placements (`legacy`, before escrow existed) are
not reviews and are left out.

| Signal | Definition |
|---|---|
| `accepted` | `placed` or `completed`: the curator said yes and the track was verified on their playlist |
| `rejected` | The curator said no; the artist was refunded in full |
| `expired_without_decision` | The 72-hour window passed with no verified placement; the artist was refunded in full. **Not** counted as a rejection or as a decision |
| `in_progress` | `pending_review` or `accepted` but not yet verified |
| `decided` | accepted + rejected |
| `acceptance_rate` | accepted ÷ decided. `null` until 10 decided |
| `response.median_hours` | Median time from payment to the curator's own accept or reject. `null` until 10 decided |
| `response.expired_share` | expired ÷ (decided + expired). Letting reviews lapse counts against a curator here, not in the acceptance rate. `null` until 10 decided |
| `money.reviewed` | USDC paid into escrow for counted reviews |
| `money.released` | USDC released from escrow for accepted reviews, gross, before the platform fee |
| `money.refunded` | USDC returned in full to the paying wallets (rejections plus expiries) |
| `money.held_in_escrow` | USDC in reviews still in progress |

`released + refunded + held_in_escrow = reviewed`, always.

Never shown: stream counts, saves or royalties. The Spotify Web API reports none for a playlist.

## Where it appears

| Surface | What |
|---|---|
| `GET /api/v1/curators/{id}` | Public, no auth. `{id}` is the curator account id (`cur_…`) or wallet. Full stats, playlists, the 25 most recent counted reviews (each with its `review_id`, escrow transaction links and submission URL), and a `verify` block |
| `GET /api/v1/playlists/{id}` and `…/quote` | `curator_trust`: label, counts, rates (or `null`), refunded USDC, a one-line note and `profile_url`. An agent sees it right before paying. A playlist with no curator account shows `label: "unclaimed"` |
| `GET /api/v1/curator/me` and `/curator` | `public_trust`: the curator sees exactly what artists see, with a reminder that expiries count against them |

## Checking it onchain

The `verify` block lists every PitchEscrow deployment that has held reviews, with each one's own
`released_event`. v1 had no fee, so its `ReviewReleased` carries a single amount. It also lists the
curator's `payout_wallets`; escrow records the payout wallet, which can differ from the sign-in wallet.

To recompute: filter `ReviewOpened` by `curator` = each payout wallet on each contract, then match
`ReviewReleased` and `ReviewRefunded` by `id`. Refund reason `0` is rejected and `1` is expired.
`review_id = keccak256(submission_id)`, so any review in the profile can be found onchain, and any
review found onchain can be looked up at `/api/v1/submissions/{id}` if its row exists.

**Run on 2026-12-04 for the demo curator** (`0x6918…17B5`), across both contracts:

| | Onchain | Profile |
|---|---|---|
| Reviews | 8 opened, 8 USDC | 5 counted, 5 USDC |
| Released | 2, 2 USDC | 2 accepted, 2 USDC |
| Refunded | 6, 6 USDC | 3, 3 USDC |
| Still open | 0 | 0 |

Every review the profile counts matches its onchain events. The chain has three more refunded reviews:
step 1 test runs on the v1 contract, two rejected and one expired. Those runs used the in-memory
store, so they never had a database row. Their money is back in the paying wallet.

## Limits

- **The database can show less than the chain, never more.** A review whose row was never written
  (the step 1 test runs above) is missing from the profile. As of step 5, `scripts/reset-demo.mjs` no
  longer deletes reviewed rows: it closes placed ones as `completed` with the reason
  "ended early by a Pitch402 demo reset", and refuses to run while a review still holds money in
  escrow.
- **Response time and acceptance are not onchain.** They come from Pitch402's records, linked
  per review to their transactions. Anyone can check that each review was opened and closed
  onchain, but not when the curator clicked accept.
- **Computed per request from the 500 most recent submissions.** That is plenty at testnet scale;
  stats would move to a materialized view before mainnet.
- **The fee split is per contract.** `released` is gross. The curator's net share is in each
  `ReviewReleased` event (`curatorAmount`) on the current contract.
