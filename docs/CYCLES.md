# Cycles, terms, rollover and the waitlist

Written for: judges, reviewers and developers integrating with Pitch402.

Step 4 makes the product rules about time real. Before this step, a cycle was only a number, and the
`cycle`, `3m` and `1y` terms changed only the price. Now each term has a length, 3m and 1y placements
carry into the cycles that follow, Pitch402 checks that curators keep tracks up for the term the artist
paid for, and a full playlist opens a waitlist for its next cycle.

## The four decisions

The project owner made these before any code was written.

| Question | Decision | Why |
|---|---|---|
| When does a cycle end? | **A fixed 30 days from when it opens.** Buys close early if all 100 spots are taken, but placements run to the end date. | Terms become predictable and match the prices: 3m = 3 cycles, 1y = 12 cycles. |
| When is a 3m or 1y curator paid? | **Everything at verification, as before.** | No contract change and no redeploy. PitchEscrow stays as audited and tested in steps 1–3. |
| What if a curator removes a track early? | **A daily re-check and a public flag.** No money moves. | The escrow is already released, so a refund would need new money paths. A public record on the submission is honest. (Step 5 chose not to aggregate it into curator stats; see [TRUST.md](TRUST.md).) |
| How does the waitlist work? | **Free to join, pay when the cycle opens.** Waitlisted wallets get the first 24 hours. | No money sits idle in escrow for a place in line, so there are no new refund paths. |

## Cycles

- A playlist's current cycle opened at `cycle_info.started_at` and ends at `cycle_info.ends_at`, exactly
  30 days later. The next cycle starts the moment the last one ends.
- Nothing has to be scheduled for a cycle to end on time. "Which cycle is it?" depends only on the
  clock, so every read of a playlist first moves it to its current cycle. The daily cron reads every
  playlist, so idle playlists move too. A playlist nobody read for months jumps straight to its
  current cycle, and its start time stays on the 30-day grid.
- Existing playlists began their cycle when migration 004 ran.

## Terms

| Term | Price | Cycles | Days |
|---|---|---|---|
| `cycle` | 1x | 1 | 30 |
| `3m` | 3x | 3 | 90 |
| `1y` | 10x | 12 | 360 |

- A term starts in the cycle where the placement is **verified**, not the cycle where it was bought.
  A review paid on day 29 and accepted on day 31 counts from the new cycle.
- A term runs to the end of the last cycle it covers. A `cycle` term bought late in a cycle is short.
  Every quote shows `term_ends_at_if_placed_now` so the buyer sees this before paying.
- When a term ends, the submission becomes **`completed`** and its spot is free again. The next daily
  sweep takes the track off the curator's playlist. The sweep leaves the track in place if it was
  already gone, or if another live submission on the same playlist placed the same track.
- Prices are never touched. A 1y placement pays once and holds its spot for 12 cycles.

## Rollover

When a cycle ends:

| Submission | What happens |
|---|---|
| `placed`, and its term covers the new cycle (3m, 1y) | Rolls over, **keeping its spot number** |
| `placed`, and its term has ended | Becomes `completed`; the spot is free |
| `pending_review` or `accepted` (review still running) | Rolls over with its spot number, so a review that straddles the end is not lost |
| `rejected`, `expired` | Stays in the old cycle; it held no spot |

Each submission now records two cycles. `cycle` is the cycle it was bought in; it never changes and
is what the receipt shows. `holds_cycle` is the cycle it holds a spot in now. The one-buyer-per-spot
rule is a unique index on `(playlist_id, holds_cycle, spot)`, so a rolled-over 1y placement blocks its
spot number in every cycle it covers, enforced by the database.

**Race safety.** In Postgres, moving a cycle is one function, `pitch402_advance_cycle`. It locks the
playlist row, rolls submissions over or completes them, then moves the cycle. Two servers advancing the
same playlist do the work once. An insert trigger refuses any sale into a cycle that has already ended
(SQLSTATE `P0402`), so a purchase in flight across a cycle boundary answers `409 cycle_changed` before
x402 settles. Nobody is charged.

## Term enforcement

- Once a day, the cron reads each connected curator playlist **once** and checks every live placement
  on it.
- Each check records `term_status.last_checked_at` and `on_playlist_at_last_check`.
- The first time a track is missing before its term ends, `term_status.removed_early_at` is set. It is
  never cleared, even if the curator puts the track back. It is a record, not a status.
- No money moves. The escrow released at verification, as the payout decision above requires. The
  flag is shown on the submission, in the curator's queue (`removed_early` count) and on the dashboard,
  stays on that submission's public record. Step 5's curator stats deliberately do not aggregate it
  ([TRUST.md](TRUST.md)).
- Anyone can trigger a check of one submission with `POST /api/v1/submissions/{id}/verify`. On a
  placed submission, verify now runs a term check. The answer comes from Spotify, not from the caller.
- Placements on a playlist whose Spotify connection is gone cannot be read, so they are counted as
  `skipped_not_connected` and not flagged. We do not mark a curator as having removed a track we
  could not look for.

## The waitlist

- When every spot in the current cycle is taken, buying answers `409 cycle_full` and points at the
  waitlist. Quoting `?next=1` does the same.
- `POST /api/v1/playlists/{id}/waitlist` with `{ "wallet", "track_uri", "term"?, "contact"? }` joins the
  next cycle's list. It is **free**. There is one entry per wallet per cycle, and joining twice
  returns the first entry. A list holds at most 500 entries.
- `GET /api/v1/playlists/{id}/waitlist?wallet=0x…` shows that wallet's place in line, and once the
  cycle opens, whether it can buy now. Contact details are never served publicly; the curator sees
  them in `GET /api/v1/curator/playlists/{id}`.
- When the next cycle opens, its waitlisted wallets have **24 hours** of priority:
  - During the window, a buy is accepted only if the x402 payment is signed by a waitlisted wallet
    that has not bought yet. Anyone else gets `409 waitlist_priority`. The check runs after the
    payment is verified and before it settles, so a refused payer is not charged.
  - Each waitlisted wallet may buy one spot with its priority. It can pick any free spot; a place in
    line is not a reservation of a particular spot number.
  - If a priority purchase fails to settle, the entry goes back to `waiting`.
  - The window closes early once everyone on the list has bought. With an empty list there is no
    window.
- Rolled-over 3m/1y placements keep their spots, so the free spots in a new cycle are 100 minus
  those.

## API changes at a glance

| Where | New |
|---|---|
| `GET /api/v1/playlists/{id}` | `cycle_info` (start, end, length, buying state, priority window, next-cycle waitlist, term end dates). Each sold spot has `bought_in_cycle`, `rolled_over`, `term_ends_at`, `removed_early_at`. A full cycle's `next_action` is the waitlist. |
| `GET /api/v1/playlists` | `cycle_ends_at`, `waitlist_url` when full |
| `GET …/quote` | `cycle_info`, `term_ends_at_if_placed_now`, `buyable_by`. A full cycle offers the waitlist. |
| `POST …/spots/{n}` | `409 cycle_full`, `409 waitlist_priority`, `409 cycle_changed`. The 402 body has `cycle_ends_at` and `buyable_by`. |
| `POST`/`GET …/waitlist` | New |
| `GET /api/v1/submissions/{id}` | `term_status` block. New status `completed`. |
| `POST …/verify` | On a placed submission: a term check |
| `GET /api/v1/cron/reviews` | Also runs the term sweep; the result is under `terms` |
| `GET /api/v1/curator/playlists/{id}` | Waitlist entries with contact details |
| `GET /api/v1/curator/submissions` | `?status=completed`; `removed_early` count |

## Configuration

`config/pitch402.config.ts`: `CYCLE_DAYS` (30), `TERM_CYCLES` (1/3/12), `WAITLIST_PRIORITY_HOURS`
(24), `WAITLIST_MAX` (500).

For testing only: `PITCH402_CYCLE_MINUTES` and `PITCH402_WAITLIST_PRIORITY_MINUTES` shorten a cycle and
the priority window. Leave them unset in any real deployment.

## Limits we are honest about

- **Early removal is not refunded.** The payout decision releases everything at verification. A
  partial refund would need funds held back per cycle, which means a contract change.
- **The term check is daily.** Vercel's Hobby plan runs cron once a day. A track taken down and put
  back within a day can go unnoticed. Anyone can run a check sooner with verify, or by calling the
  cron route.
- **Waitlist sign-up does not prove the wallet.** Anyone can add any address, but only a payment
  signed by that wallet can use its priority. So adding someone else's address gains the person
  adding it nothing. The 500-entry cap bounds spam.
- **No notifications.** Pitch402 has no email or webhook yet. Waitlisted agents poll
  `GET …/waitlist?wallet=`.
- **1y is 360 days**: 12 cycles of 30 days.
