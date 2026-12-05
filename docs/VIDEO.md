# Pitch402 demo video: voiceover script (v3, pay for review)

Total ≈ 340 words for about 2:30 (≈ 2.2 words/second, calm and confident).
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
An independent artist sends a track to forty playlist curators. // Most never answer. /
And the ones you can pay usually sell placements, / which Spotify forbids.

### 0:10 – 0:18 · Pitch402  [logo, then the landing hero: "Get your music heard and promote it with transparency."]
This is Pitch402. // Get your music heard, / and promote it with transparency.

### 0:18 – 0:32 · Why it's different  [the comparison under the hero: Credits vs USDC, then ~50% vs 90%]
Other pitch platforms sell feedback / and refund you in credits. /
Pitch402 sells a reply. // No answer in seventy-two hours, / and the USDC goes back to your wallet. /
And the curator keeps ninety percent, / where Groover pays about half.

### 0:32 – 0:42 · The deal  [hero paragraph, then the 90 / 10 split figure]
A yes puts your track on the curator's own Spotify playlist. /
A no comes with at least twenty words on why. //
The curator is paid the same either way, / so yes is never the easy money.

---

### 0:42 – 0:44 · Chapter 01 — The curator sets up
*The curator sets up.*

### 0:44 – 0:58  [/curator with a fresh wallet: the setup guide ticking 1, 2, 3, 4; paste a playlist link, "Connect this playlist", the Spotify consent screen]
A curator signs in with their wallet, / opens a listing, / and connects Spotify. /
They pick a playlist they already run. // Pitch402 adds only the tracks they accept, / to that one playlist, / and nothing else.

---

### 0:58 – 1:00 · Chapter 02 — The agent pays
*The agent pays.*

### 1:00 – 1:16  [terminal: `npm run agent:buy`, the quote, the 402, "Paid for a review", the Basescan payment]
An artist's agent picks a curator by genre and track record, / and asks for a quote. / Two USDC. //
The server answers with an HTTP 402. / The agent pays it over x402, / no account, no login, /
and the money waits in an escrow contract on Base.

---

### 1:16 – 1:18 · Chapter 03 — The curator decides
*The curator decides.*

### 1:18 – 1:28  [/curator: the review card, "You get 1.8 USDC, either way", the decline form with a live word count]
The curator sees the song, / the clock, / and exactly what they earn. /
A no without twenty real words / is refused before any money moves. / So is feedback copied from an earlier review.

### 1:28 – 1:40  [accept with a note → the curator's Spotify playlist, the track appears; then Basescan: 1.8 to the curator, 0.2 fee]
They accept. / The track lands on their playlist, / through their own Spotify login. //
Onchain, / the curator gets one point eight USDC, / and the platform keeps ten percent.

---

### 1:40 – 1:42 · Chapter 04 — Proof
*Proof.*

### 1:42 – 1:58  [receipt card: hash = hash; `npm run agent:rate`, "Rated 4/5"; curator profile JSON]
The decision's hash sits in the payout transaction, / so the words can't be edited later. /
The paying wallet rates the feedback, / signed, once. //
Every decision, / every rating, / every refund / builds the curator's public record.

---

### 1:58 – 2:00 · Chapter 05 — Why agents
*Why agents.*

### 2:00 – 2:16  [landing: "Why agents need this", the four cards in turn]
An agent can already write the pitch. / Until now it couldn't pay a curator. /
Here there's no account to open, / proof of what it bought, / a refund nobody can block, /
and a record to choose by. // An agent hiring a person, / not just an API.

### 2:16 – 2:24 · Honest by design  [/llms.txt, "What we do not claim", into the dark closing statement]
No invented stream counts. / No editorial playlists. / No guaranteed streams. //
Artists pay for a decision. / Curators are paid for their judgment.

### 2:24 – 2:30  [logo lockup, pitch402-hackathon.vercel.app]
Pitch402. // A fair hearing, / payable by agents.

---

## Shots to prepare

| Shot | How |
|---|---|
| Curator setup guide | Sign in at `/curator` with a **fresh** wallet: the demo curator is already set up and shows "4 of 4 done". Open a playlist, paste the link of a Spotify playlist that account owns, press "Connect this playlist" |
| Spotify consent screen | The Spotify account must be on the Spotify app's allowlist (developer dashboard → User Management), or Spotify refuses it. If you don't have a second account approved, stop the shot on the consent screen |
| Comparison | Landing, just under the hero |
| Why agents | Landing, top of the Agents section |

## What changed from the v1/v2 video

| Old line or shot | Why it goes |
|---|---|
| "Instant slot", "buy spot 1", tier prices (10 / 5 / 3 / 1 USDC) | Spots are no longer sold. One flat price buys a review |
| "Buying a spot places the track" | Only an accept adds the track, and the curator chooses |
| Paid terms (3 months, 1 year) | Removed. Nobody pays for time on a playlist |
| "The curator is paid when the track is verified" (v2) | The curator is paid for any valid decision |
| "Get your music heard by the right curators" | The hero now reads "Get your music heard and promote it with transparency" |
| No comparison, no curator setup, no "why agents" | Added: credits vs USDC and ~50% vs 90%, the curator connecting their own Spotify, and why agents need this |

The thumbnail keeps its "4 weeks waiting" contrast; the right-hand sign now reads "ANSWER IN 72H"
instead of "INSTANT SLOT" (`public/pitch-thumbnail-v3.jpg`, used on the landing page). Upload the same
file as the YouTube thumbnail so the two match.

## Claims to keep exactly as written

- "seventy-two hours", "twenty words", "two USDC", "one point eight", "ten percent": all match config and
  the live transactions.
- "Groover pays about half": Groover's own help page, €1 of a €2 pitch. Never say "other platforms pay 50%":
  SubmitHub does not publish its split. Do not quote either platform's user numbers.
- "Refund you in credits": both SubmitHub and Groover refund credits when nobody answers (their help pages).
- "Pitch402 adds only the tracks they accept": the Spotify permission is playlist-modify only, and the code
  writes only to the playlist the curator connected, only on accept. Do not say Spotify itself limits it to one playlist.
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
