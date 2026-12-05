# Pitch402 demo video: voiceover script (v3, pay for review)

Total ≈ 330 words for about 2:30 (≈ 2.2 words/second, calm and confident).
Each line starts when its timecode appears on screen; the bracketed cue says what the viewer sees.
`/` = short breath. `//` = a beat of silence. Lines in *italics* are optional.

Everything shown is real and on Base Sepolia testnet. The receipts on screen are from the live runs on
2026-12-05 (see CHANGELOG "v3 end to end on production"):

| Shot | Where |
|---|---|
| Accept: submission | `https://pitch402-hackathon.vercel.app/api/v1/submissions/rcpt_1649b4cde4c94c3785d1e6e127336913` |
| Accept: payout tx | `https://sepolia.basescan.org/tx/0x1985cb9a9683e2108983e7ad68b3a807afef3902ff826a4e8219de9fb5058733` |
| Decline: submission | `https://pitch402-hackathon.vercel.app/api/v1/submissions/rcpt_a851f1bdb24242aa93cc14c304031214` |
| Decline: payout tx | `https://sepolia.basescan.org/tx/0xbe9f70eb76cb046232a9f36299670259a254dab6a4cd02b0264a429d50719ea9` |
| Playlist | `https://open.spotify.com/playlist/5f27qQ2YtUAs0ucq1Mls7B` |
| Contract | `https://sepolia.basescan.org/address/0x36fC2842515CC3C57c4BcAd3F643bd48D1F1596b` |

---

### 0:00 – 0:10 · Hook  [an inbox of unanswered pitches, then a red "no reply"]
An independent artist sends a track to forty playlist curators. // Many never answer. /
And the ones you can pay are usually selling placements, / which Spotify forbids.

### 0:10 – 0:18 · Pitch402  [logo, then the landing hero]
This is Pitch402. // You pay a curator for a review, / not for a placement.

### 0:18 – 0:30 · The deal  [landing: "What a review buys", the three outcome cards]
The curator has seventy-two hours. / Accept, / and the track goes on their own Spotify playlist. /
Decline, / and they owe you twenty words of real feedback. //
They're paid the same either way, / so yes is never the easy money. / Silence refunds you in full.

### 0:30 – 0:38 · Why it's built this way  [REVIEWS.md comparison table, three rows highlight]
SubmitHub and Groover proved artists will pay for honest decisions. /
We kept that, / and added what their credits can't give you.

---

### 0:38 – 0:40 · Chapter 01 — The agent pays
*The agent pays.*

### 0:40 – 0:50  [terminal: `npm run agent:buy`, the quote lines print]
An artist's agent finds a curator by genre, / AI policy / and track record, / then asks for a quote. //
Two USDC, / one review.

### 0:50 – 1:00  [the 402, then "Paid for a review", the Basescan payment]
The server answers with an HTTP 402. / The agent pays it in USDC over x402, / no account, no login. //
The money lands in an escrow contract on Base.

---

### 1:00 – 1:02 · Chapter 02 — The curator decides
*The curator decides.*

### 1:02 – 1:12  [/curator: the review card, "You get 1.8 USDC, either way", the decline form with a live word count]
The curator sees the song, / the clock, / and exactly what they earn. /
A no needs twenty words and a fit rating, / or the decision is refused before any money moves.

### 1:12 – 1:22  [accept with a note → Spotify playlist, "Blinding Lights" appears]
They accept. / Pitch402 adds the track to their playlist through their own Spotify login. //
The artist never touches Spotify.

### 1:22 – 1:30  [Basescan: ReviewDecided event, 1.8 to the curator, 0.2 fee]
Onchain, / the escrow pays the curator one point eight USDC, / and the platform keeps ten percent.

---

### 1:30 – 1:32 · Chapter 03 — Proof
*Proof.*

### 1:32 – 1:44  [receipt card: the feedback, then "How to check it", hash = hash]
The decision carries a hash of the curator's exact words. / The same hash sits in the payout transaction. /
Edit one character later, / and anyone can see it.

### 1:44 – 1:54  [terminal: `npm run agent:rate`, "Rated 4/5"; then a stranger's signature refused]
The paying wallet rates the feedback, / signed, once. / Nobody else can.

### 1:54 – 2:06  [curator profile JSON: accepted, declined, kept, money balances]
Every rating, / every decision, / and whether accepted tracks are still on the playlist a week later /
builds the curator's public record. / Every review links to its transactions.

---

### 2:06 – 2:08 · Chapter 04 — Honest by design
*Honest by design.*

### 2:08 – 2:18  [/llms.txt, "What we do not claim"]
No stream counts. / Spotify doesn't report them, / so we never invent them. /
No editorial playlists. / No guaranteed streams. / And if the curator stays silent, / anyone can trigger the refund onchain.

### 2:18 – 2:26  [dark closing statement, into the logo]
Artists pay for a decision. // Curators are paid for their judgment. // Agents can do the whole thing.

### 2:26 – 2:30  [logo lockup, pitch402-hackathon.vercel.app]
Pitch402. // A fair hearing, / payable by agents.

---

## What changed from the v1/v2 video

| Old line or shot | Why it goes |
|---|---|
| "Instant slot", "buy spot 1", tier prices (10 / 5 / 3 / 1 USDC) | Spots are no longer sold. One flat price buys a review |
| "Buying a spot places the track" | Only an accept adds the track, and the curator chooses |
| Paid terms (3 months, 1 year) | Removed. Nobody pays for time on a playlist |
| "The curator is paid when the track is verified" (v2) | The curator is paid for any valid decision |

The thumbnail keeps its "4 weeks waiting" contrast; the right-hand sign now reads "ANSWER IN 72H"
instead of "INSTANT SLOT" (`public/pitch-thumbnail-v3.jpg`, used on the landing page). Upload the same
file as the YouTube thumbnail so the two match.

## Claims to keep exactly as written

- "seventy-two hours", "twenty words", "two USDC", "one point eight", "ten percent": all match config and
  the live transactions.
- "SubmitHub and Groover proved artists will pay for honest decisions": both pay curators per answer.
  Do not quote their user numbers on camera; they are press figures, not audited.
- Say "onchain", one word. Say "testnet" if asked; never "mainnet".
- Never say "streams", "plays" or "editorial" except to say we do not claim them.

## Recording tips
- Record each `###` block as its own take, then line each take up with its timecode in CapCut, so the
  pauses fall on the cuts.
- Read the numbers as they are written here ("one point eight", "seventy-two"). Spelled out, they are
  easier to say at pace.
- Lower the voice a little on the last line of each chapter. Land "Agents can do the whole thing." and
  the final tagline with a full stop.
- If a block runs long, cut the optional chapter words and the *italic* lines first, then the second
  sentence of the block. Leave the timing alone.
- For the Basescan shots, zoom to the Logs tab so `accepted`, `curatorAmount` and `fee` are readable.
