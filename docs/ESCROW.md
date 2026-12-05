# Paid review with escrow

Written for: whoever builds or reviews Pitch402's payment flow.

## Why this exists

Spotify forbids taking money for guaranteed playlist placement. Pitch402 therefore sells a **review**, not
a placement. The artist's USDC is held in escrow. The curator is paid only if they accept the track
**and** it is verified on their public playlist within 72 hours. A rejection, or no outcome by the
deadline, refunds the artist in full.

Decisions (2026-12-03):

| Question | Decision |
|---|---|
| What the payment buys | A refundable review. Curator paid only on accept + verified placement |
| Curator deadline | 72 hours, then automatic refund |
| How placement is verified | The curator connects Spotify once. On accept, Pitch402 adds the track, then reads the playlist back before releasing escrow |

The original plan was for curators to add tracks by hand and for Pitch402 to check the public playlist with
an app token, so curators would never log in. A live test on 2026-12-03 ruled that out: Spotify returns no
track list to an app token (`401 Valid user authentication required`) and `403 Forbidden` to a user reading
someone else's playlist. Only the playlist's owner can read its tracks, so verification needs the curator's
own connection. The cost is Spotify's development-mode cap on connected accounts until the app gets
extended access.

## Deployment

`PitchEscrow` on Base Sepolia, with the 10% platform fee:
[`0x80E20fCa66bd62E5872d98109715260993EDdb13`](https://sepolia.basescan.org/address/0x80E20fCa66bd62E5872d98109715260993EDdb13).
The first deployment, without a fee, is [`0x3511608cf001a4391c70aa8454b81193247fdaA0`](https://sepolia.basescan.org/address/0x3511608cf001a4391c70aa8454b81193247fdaA0); no review
was open on it when the server switched.
Source and tests are in [contracts/](../contracts). Redeploy with
`cd contracts && forge script script/Deploy.s.sol --rpc-url base_sepolia --broadcast`, with
`DEPLOYER_PRIVATE_KEY`, `ESCROW_OWNER` and `ESCROW_OPERATOR` set in the environment, plus optional
`ESCROW_FEE_BPS` (default 1000) and `ESCROW_FEE_RECIPIENT` (default the owner).

### Where the API's fee comes from

The split the API shows (`escrow.payout_on_accept`) is read from this contract, not from configuration
(`lib/fees.ts`):

| `fee_source` | Meaning |
|---|---|
| `review` | The review is open or closed onchain; the rate is `getReview(review_id).feeBps`, fixed when it opened. A review from the retired v1 contract shows that contract's rate (0), found from its open transaction. |
| `contract` | The review has not opened yet; the rate is the contract's current `feeBps()`, which it will get when it opens. `/.well-known/agent.json` and `/llms.txt` show this too. |
| `config` | The chain could not be read; `PITCH402_PLATFORM_FEE_BPS` is shown instead. |

So an owner `setFee` call shows up in the API within a minute, with no redeploy, and never changes what
an open review pays.

## Flow

```
artist/agent                 Pitch402 server                PitchEscrow (Base Sepolia)
     | POST /spots/:n  ---------->|                                 |
     |<-------- 402 (payTo = escrow contract)                       |
     | POST /spots/:n + payment ->| verify, reserve spot            |
     |                            | x402 settles USDC -------------->|  (lands unallocated)
     |                            | open(id, artist, curator, amt, now+72h) -> Pending
     |<-- 201 submission, status pending_review                     |
                                  |                                 |
curator: accept or reject         |                                 |
  reject ------------------------>| reject(id) -------------------->|  Refunded -> artist
  accept ------------------------>| status accepted, waits for track|
  accept also adds the track      | via the curator's Spotify login |
  POST /submissions/:id/verify -->| reads the curator's playlist    |
                                  | track present: release(id) ---->|  Released -> curator
deadline passes, still Pending    | cron, or anyone onchain:        |
                                  | refund(id) -------------------->|  Refunded -> artist
```

## Submission states

| State | Meaning | Spot |
|---|---|---|
| `pending_review` | Paid, escrowed, curator has not decided | Reserved |
| `accepted` | Curator said yes, track not yet verified on the playlist | Reserved |
| `placed` | Track verified on the playlist, curator paid | Sold |
| `rejected` | Curator said no, artist refunded | Freed |
| `expired` | Deadline passed without a verified placement, artist refunded | Freed |

The price snapshot rule is unchanged: the amount is fixed at payment and never repriced.

## Settlement

Pitch402 runs its own x402 facilitator (`X402_FACILITATOR=self`, [lib/facilitator.ts](../lib/facilitator.ts))
using x402's facilitator code and the operator wallet to pay gas. On 2026-12-03 the public x402.org
facilitator's Base Sepolia gas wallet held about 0.0000001 ETH and every settlement through it failed with
`gas required exceeds allowance`. Submitting a buyer's signed `transferWithAuthorization` is not privileged:
the signature fixes payer, payee and amount, so the submitter cannot change the payment.

## Trust model

- **The artist's refund does not depend on our server.** `refund(id)` is permissionless after the
  deadline. Anyone, including the artist's agent, can call it onchain.
- **The operator key is trusted** to allocate incoming funds to the right review (`open`) and to confirm
  placements (`release`). x402's `exact` scheme sends USDC straight to the contract with no callback, so
  something has to say which payment belongs to which review. The contract limits the damage: it can only
  allocate funds that are actually unallocated, and it can never pay a curator after the deadline.
- **The refund goes to the wallet that paid**, taken from the verified x402 payment, not from a `buyer`
  field the caller types in.
- `release` is only possible up to the deadline and `refund` only after it, so the two can never race.

## API changes

| Endpoint | Change |
|---|---|
| `POST /api/v1/playlists/:id/spots/:n` | Pays the escrow contract. Returns a submission in `pending_review` with its deadline |
| `GET /api/v1/submissions/:id` | New. Status, deadline, escrow tx hashes. Replaces the receipt as the main record |
| `POST /api/v1/submissions/:id/accept` | New. Curator only |
| `POST /api/v1/submissions/:id/reject` | New. Curator only. Refunds onchain |
| `POST /api/v1/submissions/:id/verify` | New. Checks the public playlist and releases escrow if the track is there. Anyone may call it |
| `GET /api/v1/cron/reviews` | New. Re-opens escrow for stranded payments and refunds expired reviews. Refunds are also callable onchain by anyone |
| `GET /api/v1/receipts/:id` | Kept as an alias of the submission while clients migrate |

Accept and reject need the playlist's curator, signed in with their wallet or using an agent key they
minted; see [CURATORS.md](CURATORS.md). `PITCH402_CURATOR_TOKEN` remains as an operator override. Reviews
pay out to the playlist's payout wallet.

The cron endpoint is `GET /api/v1/cron/reviews` (Vercel Cron, daily on the Hobby plan). Reading a
submission past its deadline also refunds it, so refunds do not wait for the cron.

## Not in this step

- Refunding part of the payment if a track is removed before its term ends. Step 4 checks every placement daily and records early removal publicly (`term_status.removed_early_at`), but the escrow still releases in full at verification. See [CYCLES.md](CYCLES.md).
