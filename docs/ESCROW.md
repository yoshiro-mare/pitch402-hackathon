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
| Who adds the track | The curator, by hand in Spotify. Pitch402 verifies the public playlist |

The last choice means curators no longer need to connect Spotify. That removes Spotify's developer-mode
cap on authorized users from the critical path. Verification reads the public playlist with an app token
(client credentials), which needs no curator authorization.

## Deployment

`PitchEscrow` on Base Sepolia:
[`0x3511608cf001a4391c70aa8454b81193247fdaA0`](https://sepolia.basescan.org/address/0x3511608cf001a4391c70aa8454b81193247fdaA0).
Source and tests are in [contracts/](../contracts). Redeploy with
`cd contracts && forge script script/Deploy.s.sol --rpc-url base_sepolia --broadcast`, with
`DEPLOYER_PRIVATE_KEY`, `ESCROW_OWNER` and `ESCROW_OPERATOR` set in the environment.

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
curator adds track in Spotify     |                                 |
  POST /submissions/:id/verify -->| reads public playlist           |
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
| `POST /api/v1/cron/expire` | New. Refunds expired submissions. Also callable onchain by anyone |
| `GET /api/v1/receipts/:id` | Kept as an alias of the submission while clients migrate |

Curator authentication arrives properly in step 2. Until then, accept and reject take a per-playlist
curator token.

## Not in this step

- Platform fee and per-curator payout wallets: step 2. The contract pays the `curator` address recorded
  at `open`, so per-curator payouts need no contract change.
- Checking that an accepted track stays on the playlist for its full term: step 4.
