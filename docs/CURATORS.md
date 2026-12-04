# Curator accounts

Written for: whoever builds or reviews Pitch402's curator side.

## Why this exists

v2's first step put paid review behind escrow, but every curator action used one shared token from the
server's environment, and every review paid out to one wallet from the environment. That works for one
demo curator, not for a marketplace. It also left a hole: anyone could start the Spotify connect flow
for any playlist and attach their own Spotify account to it.

Decisions (2026-12-03):

| Question | Decision |
|---|---|
| How curators sign in | With the wallet that gets paid (Sign-In with Ethereum, EIP-4361). No email, no password |
| How a curator's agent acts | A per-curator API key, minted from a wallet session and revocable |
| Platform fee | 10% of an accepted review, taken onchain by PitchEscrow at release. Refunds pay no fee |
| Prices | Per playlist. Curators edit tier prices and term multipliers; tier bands stay fixed |

## Sign-in

```
GET  /api/v1/curator/auth/nonce     -> { nonce, message: { domain, uri, chainId: 84532, version, statement, nonce } }
     build the EIP-4361 message from those fields + your address, sign it (personal_sign)
POST /api/v1/curator/auth/verify    { message, signature } -> { token, expires_at, curator }
```

The server checks that the message names this host and chain 84532, that the nonce was issued here in
the last 10 minutes and has not been used, and that the signature recovers to the address in the message
(smart wallets verify through ERC-1271/6492 onchain). The first sign-in from a wallet creates the
curator account. The session token lasts 7 days. `DELETE /api/v1/curator/auth/session` signs out.

## Credentials

| Kind | Made by | Lasts | Can |
|---|---|---|---|
| Session `p402_s_…` | Wallet sign-in | 7 days | Everything below |
| Agent key `p402_k_…` | `POST /api/v1/curator/keys` from a session | Until revoked | Read the queue, accept, reject, edit name and prices, connect Spotify |
| Operator token | `PITCH402_CURATOR_TOKEN` env | Until rotated | Act on any playlist. For the demo and support |

An agent key cannot change the payout wallet, open a playlist or mint other keys: those need the wallet
itself. Only the sha256 of each token is stored, so a database leak leaks no working credential. A
curator holds at most 10 active agent keys.

## Ownership

Every playlist has a `curator_id`. Accept, reject, playlist edits and the Spotify connect flow all check
that the caller owns the playlist; otherwise 403 `not_your_playlist`. Gating Spotify connect closes the
takeover above: the callback trusts only an OAuth `state` that connect issued, so no one can reach it
for a playlist they do not own.

## Endpoints

| Endpoint | Who |
|---|---|
| `GET /api/v1/curator/auth/nonce`, `POST /api/v1/curator/auth/verify` | Anyone with a wallet |
| `DELETE /api/v1/curator/auth/session` | Session or key: revokes the token used |
| `GET /api/v1/curator/me` | Session or key |
| `GET /api/v1/curator/submissions?status=&playlist=` | Session or key. The queue across your playlists |
| `GET, POST /api/v1/curator/playlists` | GET: session or key. POST: session |
| `GET, PATCH /api/v1/curator/playlists/:id` | Owner. `payout_wallet` needs a session |
| `GET, POST /api/v1/curator/keys`, `DELETE /api/v1/curator/keys/:id` | Session |
| `POST /api/v1/submissions/:id/accept`, `/reject` | Owner, or the operator token |
| `GET /api/v1/curator/spotify/connect?playlist=` | Owner, or the operator token |

The dashboard at `/curator` is a thin client over these endpoints.

## Pricing

```
PATCH /api/v1/curator/playlists/:id
{ "tiers": { "top": "25", "shelf": "2.5" }, "term_multipliers": { "1y": 8 } }
```

Tier ids are `top` (spot 1), `front` (2–3), `mid` (4–10), `shelf` (11–100). Prices are positive USDC
with at most 6 decimals and at most 10,000. Multipliers are whole numbers from 1 to 100, and `cycle`
stays 1. New prices reach the next quote and the next x402 payment requirement immediately. A paid
submission keeps the price it paid, as before.

## Platform fee

PitchEscrow now takes a fee on `release` only: `fee = amount * feeBps / 10000`, rounded down, sent to
`feeRecipient`; the curator gets the rest. The rate is snapshotted on each review when it opens, so a
later change never touches an open review. It is capped at 20% in the contract. Reject and refund return
100% to the artist. Every submission shows the split under `escrow.payout_on_accept`.

## Storage

Migration [003_curators.sql](../supabase/migrations/003_curators.sql) adds `curators`, `curator_tokens`
and `siwe_nonces`, adds `curator_id`, `tiers` and `term_multipliers` to `playlists`, and assigns the
demo playlist to the project wallet. Without Supabase, the same data lives in memory for local
development.

## Tested

`node scripts/curator-flow.mjs --base <url>` runs 32 checks with throwaway wallets and spends nothing:
sign-in, nonce replay, wrong domain, forged signature, ownership refusals, pricing edits reaching public
quotes, validation, agent key limits, revocation and sign-out.

It creates one `flow-…` playlist and two curator accounts. Run against a deployment with
`--env-file=.env.local` (the same database), it deletes them at the end, even when a check fails. It
never deletes a playlist that has a submission, or a curator who owns a playlist or a submission.
`--keep` leaves them in place. Against the in-memory store there is nothing to clean.
