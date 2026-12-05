# Paid review with escrow

Written for: whoever builds or reviews Pitch402's payment flow.

## What the payment buys

Spotify forbids taking money for guaranteed playlist placement. Pitch402 sells a **review**: a decision,
with reasons, from the curator who owns the playlist. The artist's USDC is held in the `PitchEscrow`
contract until one of these happens:

| Outcome | Who acts | Money |
|---|---|---|
| **Accept**, with a short note | Curator, within 72 hours | Curator paid (review price minus the platform fee). The track is added to the curator's own Spotify playlist |
| **Decline**, with at least 20 words of feedback and a 1–5 fit rating | Curator, within 72 hours | Curator paid, the same amount as an accept |
| **Pass** (cancel) without reviewing | Curator, any time before deciding | Artist refunded in full, no fee |
| **No decision** by the deadline | Nobody; anyone can call `refund` onchain | Artist refunded in full, no fee |

The curator is paid the same for yes and no. That is the point: under v2 (below) a curator was paid only
for a placement, which is the shape Spotify calls payola, and it gave them a reason to say yes. Now a
yes earns nothing extra, and a no has to carry feedback the artist can use. This is the model SubmitHub
and Groover run; see the benchmark in [REVIEWS.md](REVIEWS.md).

Decisions (2026-12-05, by the project owner):

| Question | Decision |
|---|---|
| Who gets paid for what | The curator, for any valid decision. Accept or decline pays the same |
| Contract | New v3 contract with `decide(id, accepted, feedbackHash)`, rather than reusing v2's `release`/`reject` |
| What a decline must carry | At least 20 words and a fit rating from 1 to 5. An accept needs a note of at least 3 words |
| Proof of the feedback | `keccak256` of the exact decision text goes onchain in `ReviewDecided` |
| Platform fee | 10%, unchanged, fixed per review when it opens |

## Deployments

| Version | Address (Base Sepolia) | Paid out on | Status |
|---|---|---|---|
| v4 | [`0x299746f107AB720EF2409fD413AC349Bf9D65997`](https://sepolia.basescan.org/address/0x299746f107AB720EF2409fD413AC349Bf9D65997), deployed 2026-12-05 ([tx](https://sepolia.basescan.org/tx/0xd6463f81ca46baebebd481321982eabc30d539e3cb9b44f3f9af5840006bfa09)) | `decide`, or `decideWithSwap` to pay the curator in ETH or WETH through Uniswap ([UNISWAP.md](UNISWAP.md)) | Current |
| v3 | [`0x36fC2842515CC3C57c4BcAd3F643bd48D1F1596b`](https://sepolia.basescan.org/address/0x36fC2842515CC3C57c4BcAd3F643bd48D1F1596b), deployed 2026-12-05 | `decide`, accept or decline | Retired. No review was open when the server switched |
| v2 | [`0x80E20fCa66bd62E5872d98109715260993EDdb13`](https://sepolia.basescan.org/address/0x80E20fCa66bd62E5872d98109715260993EDdb13) | `release` after a verified placement | Retired. No review was open when the server switched |
| v1 | [`0x3511608cf001a4391c70aa8454b81193247fdaA0`](https://sepolia.basescan.org/address/0x3511608cf001a4391c70aa8454b81193247fdaA0) | `release`, no fee | Retired |

Every deployment stays listed in `ESCROW_DEPLOYMENTS`, with the name of its paid and refunded events, so
the public curator record can still be checked against older reviews.

Source and tests are in [contracts/](../contracts) (148 Foundry tests, plus 5 fork tests against Base Sepolia's Uniswap pools, including invariant tests that the
contract never pays out more than it holds). Deploy with
`cd contracts && forge script script/Deploy.s.sol --rpc-url base_sepolia --broadcast`, with
`DEPLOYER_PRIVATE_KEY`, `ESCROW_OWNER` and `ESCROW_OPERATOR` in the environment, plus optional
`ESCROW_FEE_BPS` (default 1000), `ESCROW_FEE_RECIPIENT` (default the owner), `ESCROW_SWAP_ROUTER` (default
Uniswap Universal Router 2.1.2) and `ESCROW_PERMIT2` (default Permit2). Then set
`PITCH402_ESCROW_ADDRESS` on the server.

## The contract

```solidity
open(id, artist, curator, amount, deadline)   // operator: allocate a settled x402 payment to a review
decide(id, accepted, feedbackHash)            // operator, until the deadline: pay the curator, either way
decideWithSwap(id, accepted, feedbackHash, s) // v4, operator: the same, with the curator's share swapped on Uniswap; USDC on any failure
cancel(id)                                    // the review's curator or the operator: refund in full
refund(id)                                    // anyone, after the deadline: refund in full
```

- `decide` refuses a zero `feedbackHash` (`EmptyFeedback`), a review that is not pending, and any call
  after the deadline. It emits
  `ReviewDecided(id, curator, accepted, feedbackHash, curatorAmount, fee)`.
- `cancel` can be sent by the curator's own wallet, so a curator can pass on a review without
  Pitch402's server.
- `refund` is permissionless after the deadline, so the artist's refund never depends on Pitch402.
- `decide` works only up to the deadline and `refund` only after it, so the two cannot race.
- Statuses onchain: `Pending`, `Decided` (with `accepted`), `Refunded` (reason `Cancelled` or
  `Expired`).

## The feedback hash

The server validates the decision text first (see [REVIEWS.md](REVIEWS.md)), then sends
`decide(id, accepted, keccak256(utf8(preimage)))` where

```
preimage = JSON.stringify({ v: 3, submission_id, accepted, fit_rating, feedback })
```

The submission (`GET /api/v1/submissions/:id`) serves `decision.hash_preimage` and
`decision.feedback_hash`. Anyone can hash the preimage and compare it with the `feedbackHash` in the
payout transaction's `ReviewDecided` event. If the text served today does not hash to what the curator
committed to when paid, it was edited.

The text itself stays offchain: it is the artist's private feedback, and a 2,000-character string per
review would cost more gas than the review.

## Flow

```
artist/agent                 Pitch402 server                    PitchEscrow (Base Sepolia)
     | POST /spots/:n  ---------->|                                     |
     |<-------- 402 (payTo = escrow contract)                           |
     | POST /spots/:n + payment ->| verify, reserve a review slot       |
     |                            | x402 settles USDC ------------------>|  (lands unallocated)
     |                            | open(id, artist, curator, amt, +72h) |  Pending
     |<-- 201 submission, status pending_review                         |
                                  |                                     |
curator: accept { note }  ------->| validate, decide(id, true, hash) -->|  Decided -> curator paid
                                  | add the track to the curator's      |
                                  | playlist with their Spotify login   |
curator: reject { feedback,       |                                     |
                  fit_rating } -->| validate, decide(id, false, hash) ->|  Decided -> curator paid
curator: cancel ----------------->| cancel(id) ------------------------->|  Refunded (Cancelled)
deadline passes, still Pending    | cron, or anyone onchain:            |
                                  | refund(id) ------------------------->|  Refunded (Expired)
artist: rate { usefulness,        |                                     |
               signature } ------>| records the rating for the curator's public record
```

The onchain `decide` goes first. The database is updated only after it confirms, so a curator is never
shown as paid when they were not. If the Spotify write fails after an accept, the curator is still paid
(they made the decision) and the submission shows `spotify.status: "failed"` with a `retry` action:
accepting again retries the write and moves no money.

## Submission states

| State | Meaning | Holds a review slot |
|---|---|---|
| `pending_review` | Paid and held; the curator has not decided | Yes, and carries into the next cycle |
| `accepted` | Curator said yes with a note and was paid; the track is on their playlist | Yes, for the cycle it was bought in |
| `declined` | Curator said no with feedback and a fit rating, and was paid | Yes, for the cycle it was bought in |
| `cancelled` | Curator passed without reviewing; artist refunded | No |
| `expired` | No decision by the deadline; artist refunded | No |

Older rows keep their v2 states: `placed`, `rejected` (refunded), `completed`, and `legacy` for v1. The
price snapshot rule is unchanged: the amount is fixed at payment and never repriced.

## Where the API's fee comes from

The split the API shows (`escrow.payout_on_decision`) is read from the contract, not from configuration
(`lib/fees.ts`):

| `fee_source` | Meaning |
|---|---|
| `review` | The review is open or closed onchain; the rate is `getReview(review_id).feeBps`, fixed when it opened. Reviews on retired contracts show that contract's rate, found from their open transaction |
| `contract` | The review has not opened yet; the rate is the contract's current `feeBps()`. `/.well-known/agent.json` and `/llms.txt` show this too |
| `config` | The chain could not be read; `PITCH402_PLATFORM_FEE_BPS` is shown instead |

## Settlement

Pitch402 runs its own x402 facilitator (`X402_FACILITATOR=self`, [lib/facilitator.ts](../lib/facilitator.ts))
using x402's facilitator code and the operator wallet to pay gas. On 2026-12-03 the public x402.org
facilitator's Base Sepolia gas wallet was empty and every settlement through it failed. Submitting a
buyer's signed `transferWithAuthorization` is not privileged: the signature fixes payer, payee and
amount.

## Trust model

- **The artist's refund does not depend on our server.** `refund(id)` is permissionless after the
  deadline.
- **The curator can pass without our server.** `cancel(id)` accepts the curator's own wallet.
- **The operator key is trusted** to allocate incoming funds to the right review (`open`) and to submit
  the curator's decision (`decide`). x402's `exact` scheme sends USDC straight to the contract with no
  callback, so something has to say which payment belongs to which review. The contract limits the
  damage: it can only allocate funds that are actually unallocated, it never pays after the deadline,
  and it pays only the curator named at `open`.
- **What the operator cannot fake:** the payout goes to the curator either way, so the operator has no
  outcome to steer money toward. The feedback hash pins the text the artist reads.
- **The refund goes to the wallet that paid**, taken from the verified x402 payment.

## API

| Endpoint | Who | What |
|---|---|---|
| `POST /api/v1/playlists/:id/spots/:n` | Anyone | Pays the escrow contract. Body `{ track_uri, ai_usage }`. Returns a submission in `pending_review` with its deadline |
| `GET /api/v1/submissions/:id` | Anyone | Status, deadline, decision and its hash, escrow tx links, Spotify write, kept check |
| `POST /api/v1/submissions/:id/accept` | Curator | `{ note, fit_rating? }`. Pays the curator and adds the track. Again after a failed Spotify write: retries the write only |
| `POST /api/v1/submissions/:id/reject` | Curator | `{ feedback, fit_rating }`. Pays the curator |
| `POST /api/v1/submissions/:id/cancel` | Curator | `{ reason? }`. Refunds the artist |
| `POST /api/v1/submissions/:id/rate` | Paying wallet | `{ usefulness, signature }`, once, after a decision |
| `POST /api/v1/submissions/:id/verify` | Anyone | Kept check: is the accepted track on the playlist now? Moves no money |
| `GET /api/v1/cron/reviews` | Cron | Re-opens escrow for stranded payments, refunds expired reviews, runs the daily kept check |
| `GET /api/v1/receipts/:id` | Anyone | Alias of the submission |

Curators sign in with their wallet or use an agent key they minted; see [CURATORS.md](CURATORS.md).
Reading a submission past its deadline also refunds it, so refunds do not wait for the cron.

## v2, for the record

From 2026-12-03 to 2026-12-05 the curator was paid only when they accepted **and** the track was then
verified on their playlist; a rejection refunded the artist. It worked, but it paid for placements, which
is what Spotify's rules forbid, and it made "no" cost the curator their fee. v3 replaced it. v2 rows are
kept and shown as history.
