# Reviews: what an artist pays for

Written for: judges, reviewers and anyone integrating Pitch402.

An artist, or the agent working for them, pays a curator a flat price for a **review** of one track. Within
72 hours the curator accepts or declines. Either way the curator is paid and the artist gets a decision
with reasons. An accepted track is added to the curator's own Spotify playlist automatically. Silence, or
a curator passing without reviewing, refunds the artist in full.

The money side is in [ESCROW.md](ESCROW.md); how curators are judged is in [TRUST.md](TRUST.md).

## Why this model

We looked at the two services that already run paid music submissions at scale. Figures are from their
public pages and press as of December 2026; neither publishes full numbers, so treat them as approximate.

| | SubmitHub | Groover | Pitch402 |
|---|---|---|---|
| Price per curator | Credits, about $0.78–$1 each; a curator charges 1–4 | About €2 per curator, bought as credits | A flat USDC price the curator sets (default 2) |
| Curator's share | Not published | About €1 per answer, about half | 90%: the price minus a 10% fee, fixed onchain per review |
| Paid for | A decision, yes or no | An answer, yes or no | A decision, yes or no |
| Deadline | 72 hours | 7 days | 72 hours, enforced by the contract |
| What a "no" must carry | About 20 words | A written answer | At least 20 words and a 1–5 fit rating |
| No answer | Credit back | Credit back | USDC back to the paying wallet, onchain, callable by anyone |
| Refund form | Platform credits | Platform credits | USDC, withdrawable anywhere |
| Proof the feedback was given | The platform's word | The platform's word | Feedback hash in the payout transaction |
| Curator record | Approval rate, response time | Response rate, share rate | Acceptance, response time, expiry share, feedback usefulness, kept share; every review linked to its escrow transactions |
| Agents can use it | No | No | Built for it: x402 payment, JSON API, `llms.txt`, skill file |

What we took from them:

- **Pay for the decision, not the outcome.** SubmitHub calls paying curators for adds "payola", and
  Spotify's own guidance bans services that promise placement for pay. Both services pay the curator for
  the answer. So do we.
- **A "no" must be useful.** SubmitHub's minimum of about 20 words on a decline is the reason artists
  accept rejections there. We kept the same bar and added a fit rating so declines are comparable.
- **A deadline with a refund.** 72 hours, as SubmitHub. Groover's 7 days is slower for the artist.

Where we go further, because the rails allow it:

- **Refunds are money, not credits, and do not need us.** After the deadline anyone can call
  `refund(id)` on the contract. Groover and SubmitHub refund into their own credit balance.
- **The curator's record is checkable.** Payouts and refunds are onchain events, and each decision
  commits to its feedback text by hash. A curator cannot rewrite a review after being paid, and Pitch402
  cannot invent a payout.
- **Artists rate the feedback, signed by the wallet that paid.** Only the payer can rate, once, and the
  rating feeds the curator's public record.
- **We track whether curators keep what they accept.** Pitch402 reads the playlist daily and records
  whether an accepted track was still there 7 days later. Neither service shows this.
- **An agent can do the whole loop.** Find a curator by genre and record, pay over x402, read the
  decision, rate it. No account, no OAuth for the artist.

What we do not copy: credits (USDC is already the unit), and curator payouts that depend on saying yes.

## The decision rules

Defined in `FEEDBACK_RULES` ([config/pitch402.config.ts](../config/pitch402.config.ts)) and enforced in
[lib/feedback.ts](../lib/feedback.ts) **before** any money moves. A decision that breaks them is refused
with a message saying what is missing, and the curator is not paid.

| | Accept | Decline |
|---|---|---|
| Field | `note` | `feedback` (`reason` is accepted as the v2 alias) |
| Minimum | 3 words | 20 words |
| Fit rating `fit_rating` | Optional, 1–5 | Required, 1 (not a fit) to 5 (perfect fit) |
| Maximum length | 2,000 characters | 2,000 characters |
| Curator paid | Review price minus 10% | The same |
| Spotify | Track appended to the end of the curator's playlist | Nothing |

A word is any whitespace-separated token with a letter or digit in it, so "— !" does not count.

**No copy-paste.** A decision whose text nearly repeats feedback the same curator already gave, on any of
their playlists, is refused with `400 duplicate_feedback` before any money moves, naming the earlier
submission and the similarity. Similarity is the Jaccard index of word 3-grams (case and punctuation
ignored); the threshold is 0.8 (`DUPLICATE_FEEDBACK`). Only texts of 20 words or more are compared, so
"Love it, added" can be said twice. This catches a template with the track name swapped in; a template
reworded enough to pass is what complaints are for.

## The artist's rating

After a decision, the wallet that paid can rate how useful the feedback was, once, from 1 (useless) to
5 (very useful):

```
POST /api/v1/submissions/:id/rate
{ "usefulness": 4, "signature": "0x…" }
```

The signature is a `personal_sign` of exactly

```
Pitch402: I rate the feedback on submission {id} as {usefulness} out of 5.
```

by the paying wallet. Smart-contract wallets work too (ERC-1271 and ERC-6492 are checked). The message
to sign is served in the submission's `decision.rate.message`. No login is needed, so an agent wallet can
rate on its own.

## Bad reviews: complaints

Word counts and the copy-paste guard catch the empty review. They cannot catch a review that is long and
unique but shows the curator did not listen. For that, the paying wallet can complain, once, within 7
days of the decision:

```
POST /api/v1/submissions/:id/complain
{ "reason": "copy_paste", "details": "optional, up to 500 characters", "signature": "0x…" }
```

| `reason` | Meaning |
|---|---|
| `copy_paste` | Copy-pasted or template feedback |
| `did_not_listen` | The feedback shows they did not listen (wrong genre, wrong instruments, wrong length) |
| `off_topic` | Incoherent, or about another track |
| `abusive` | Abusive or offensive |

**Disagreeing with a decision is not a reason.** The artist paid for an honest answer, not a yes. A
decline with real reasons is the product working.

The signature is a `personal_sign` of `Pitch402: I report the review on submission {id}: {reason}.` by the
paying wallet; `decision.complain` serves the reasons, the message, and when the window ends. Errors:
`invalid_reason`, `not_the_payer`, `already_complained`, `complaint_window_closed`.

**The ruling.** Pitch402's operator reads the feedback against the track and rules
(`POST /api/v1/submissions/:id/complaint/resolve`, operator token only; a curator never rules on their own
review):

- **Dismissed**: a note says why; nothing else changes.
- **Upheld**: Pitch402 first refunds the full price to the paying wallet **from its own fee revenue**, then
  records the ruling with that transaction. The server checks onchain that the transaction moved at least
  the price in USDC to the payer before it accepts it. The curator keeps the escrow payout, which already
  happened, but the upheld complaint goes on their public record.

**Suspension.** 3 upheld complaints within 90 days (`COMPLAINTS`) pause the curator's playlists: playlist
detail serves `suspended: true` and buys answer `403 curator_suspended` before the 402, so nothing is
charged. Selling resumes as upheld complaints age out of the window.

Why no contract change: the escrow pays the curator at decision time, and holding that payment through a
complaint window would make every curator wait 7 days to be paid for every review. Refunding upheld
complaints from the platform's 10% keeps curators paid on time and puts the cost of a bad curator on the
party that vets them. A v4 escrow with an onchain challenge window is the trustless version, left for
later.

## The kept check

Nobody pays for how long a track stays, and Pitch402 never removes an accepted v3 track. But an artist
should know whether a curator keeps what they accept. So the daily check reads each accepted track's
playlist for 30 days (`KEEP_WATCH_DAYS`) and the submission's `term_status` says one of:

| `status` | Meaning |
|---|---|
| `not_added` | The Spotify write did not happen (yet) |
| `watching` | Added; not yet checked 7 days later |
| `kept` | Still on the playlist at a check 7 or more days after it was added |
| `removed` | Gone from the playlist before 7 days |

The curator's record shows the kept share once 5 accepted tracks have a result.

## Choosing a curator

Every playlist and quote carries what an artist needs before paying:

- **`genres`**: up to 5 tags the curator sets. Filter with `GET /api/v1/playlists?genre=pop` (substring
  match).
- **`ai_policy`**: `open`, `disclosed`, `no_generated` or `no_ai`. The buy body carries
  `ai_usage: "none" | "assisted" | "generated"`; a mismatch is refused with 400 before any payment is
  described. Filter with `?ai_usage=generated`.
- **`vetting`**: whether the curator proved ownership of the Spotify playlist (by connecting it; we refuse
  a playlist the connecting account does not own), and its follower count against a 100-follower minimum
  (`PITCH402_MIN_FOLLOWERS`). The minimum is a label, not a block: below it the playlist still sells
  reviews. Filter with `?vetted=1`.
- **`curator_trust`**: the record described in [TRUST.md](TRUST.md).

Followers is the only audience number shown. The Spotify Web API reports no plays, saves or royalties
for a playlist, and Pitch402 never estimates them.

## Review slots

A cycle is 30 days with 100 review slots, so a curator is never asked for more reviews than they offered.
The slot number is an id, not a playlist position, and the price does not depend on it. A review waiting
for a decision carries into the next cycle; a decided one frees its slot when the cycle ends. See
[CYCLES.md](CYCLES.md).
