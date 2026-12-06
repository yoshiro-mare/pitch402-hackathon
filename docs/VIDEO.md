# Pitch402 demo video: script, shot list and motion graphics

Written for: Carlos (recording and voice) and the Claude chat that makes the motion graphics and b-roll.

Everything shown is real, on Base Sepolia testnet. The script is Carlos's own, corrected so every claim
matches the product. About 420 words, so 3:00 to 3:10 at a calm pace. If that runs long, trim the intro,
not "How it works".

**What's new since the last version of this file (2026-12-05):**

| Change in the product | What it changes in the video |
|---|---|
| **Uniswap, pay with ETH.** An artist or agent holding only ETH gets a ready swap from the quote that turns it into exactly the review price in USDC | One new line in "How it works", shot H2 |
| **Uniswap, curators paid in ETH or WETH.** A "Get paid in" setting on `/curator`. The swap happens in the same transaction as the decision; the 10% fee and refunds stay USDC | One new line in "How it works", shots H3 and H7 |
| **Escrow moved to PitchEscrow v4** `0x2997…5997`. v3 `0x36fC…596b` is retired | Show v4 on Basescan. The v3 receipts still work as history |
| **The demo playlist is set to "Get paid in: ETH"** | An accept you record now pays the curator in ETH. That's the Uniswap shot, so leave it on |
| **Pay with ETH on the pitch form** (step 04). Choosing ETH always swaps the full price, whatever USDC the wallet holds | Shot H2 records it in the page, from your own wallet |
| **"Your submissions"** under the pitch form: every review a wallet paid for, with its status; click one to open its receipt | New shot H7, and an optional script line |
| **Feedback framing.** Pitch402 sells a curator's feedback; adding the track is the curator's choice if they like it. "Paid playlist pitching" reads as paying for a spot, which Spotify forbids | Script lines reworded: "pay for their feedback", "if they like it, they add it", "you pay for the feedback, never for the spot". Shot cues follow |
| **Landing hero** is now two full-width lines: "Get your music heard. / Promote it with transparency." The comparison claims sit on separate lines | Only the look of S1 |

---

## Script

**Intro** (CC0 footage, about 55 s)

Spotify, YouTube and Apple Music aren't going anywhere. Some think these platforms are messy, rigged,
unfair. Yet they're robust enough.
Rebuilding streaming, licensing or music sales at a hackathon doesn't make sense to me. After six years
fully immersed in web3, the future I believe in isn't built on artist versus platform. It's a more
efficient ecosystem: labels, managers, scouts, musicians and curators, all using agents. Not mere bots.
Humans, backed by an operator that is efficient and never gets tired.
So the question isn't how to save the artist or the music industry. It's what hyperstructures need to be
built for this new layer of content and data.

My name is Carlos Cano, musician and digital artist from Cali, Colombia, and this is Pitch402.

**Problem** (motion graphics, about 30 s)

Music feedback platforms like Groover and SubmitHub sell you a reply.
On Groover you pay two euros and the curator gets one. If they stay silent for seven days, you get
credits back, not cash.
On SubmitHub, refunds are credits too, and the platform doesn't publish the curator's cut.
You pay for feedback; placement is never guaranteed. And they're built for a person with a login, not
for an agent.

**Solution** (screen, about 30 s)

Pitch402 sells the same thing: a reply.
If the curator likes your track, they add it to their own Spotify playlist.
If it's not a fit, you get at least twenty words on why.
You pay for the feedback, never for the spot.
Either way, the curator is paid the same, so yes is never the easy money.
And if they stay silent, your USDC goes straight back to your wallet, onchain. Anyone can trigger the
refund.

**How it works** (screen, about 45 s)

You pick a curator and pay for their feedback: two USDC by default.
*New:* Rather pay in ETH? Uniswap swaps it into exactly the price before you pay.
The curator has seventy-two hours.
If they like it, they add the track to their playlist, automatically.
If it's not for them, you still get their feedback.
*Optional:* Every review you pay for stays in one list, tied to your wallet.
If they say nothing, your money comes back in USDC, not credits.
The curator keeps ninety percent, and Pitch402 takes ten, visible onchain.
*New:* And curators choose how they're paid: USDC, or ETH through Uniswap, in the same transaction as
their decision.
Every payment is public and linked to the curator's record.

**Close** (motion graphics + one screen, about 15 s)

A clear price. A real refund. A public record. And the whole thing is an API, so your agent can get
your music heard while you sleep.
Send your track. Get honest feedback. No answer, your money back.

---

## Before you record

1. **Two reviews waiting, paid from your artist wallet.** You already have them: "Sangre y Camino" and
   "Mente Solar", paid from `0x9473…d2A7`, in review until Dec 8. The curator accepts one and declines
   the other on camera (H5, H6); "Your submissions" then shows both results (H7). Need fresh ones?
   Pitch again from the same wallet. The agent (`npm run agent:buy`) is only needed for the close (C1).
2. **Leave "Get paid in" on ETH** for the demo playlist. The accept then shows the Uniswap payout on
   Basescan. Switch it to USDC only if you want a plain "1.8 USDC" transfer instead.
3. **A wallet with test ETH for the ETH payment.** Choosing ETH now always swaps the whole price, even if
   the wallet also holds USDC, so your artist wallet `0x9473…d2A7` works (it has 0.1 test ETH). One swap
   costs about 0.00065 ETH plus gas.
4. **Don't decide the two reviews before recording**: H5 and H6 need them still in review.
5. **Sign in to `/curator`** with the demo curator wallet.
6. **Browser:** fresh profile, bookmarks bar hidden, zoom 125%, 1920×1080. A JSON viewer extension makes
   the API shots readable.
7. **Recording:** each shot about 10 s longer than its line. Slow scrolls; keep the mouse still when not
   clicking.

## Shot list

**Intro:** your CC0 footage plus a name card. **Problem:** motion graphics only (below).

**Solution**

| # | Record | Over the line |
|---|---|---|
| S1 | Landing: the two-line hero, then a slow scroll to "Credits vs USDC" and "~50% vs 90%" | "Pitch402 sells the same thing: a reply" |
| S2 | The receipt card in the hero (a v4 review): accepted track, the curator's note, "curator paid 1.8 USDC as 0.00055 ETH via Uniswap", "feedback hash matches the payout transaction" | "If the curator likes your track…" |
| S3 | The Spotify playlist with the accepted track: <https://open.spotify.com/playlist/5f27qQ2YtUAs0ucq1Mls7B> | "…their own Spotify playlist" |
| S4 | A decline's feedback: <https://pitch402-hackathon.vercel.app/api/v1/submissions/rcpt_a851f1bdb24242aa93cc14c304031214>, zoomed on the feedback text | "If it's not a fit, you get at least twenty words…" |
| S5 | The 90 / 10 split figure on the landing (the Uniswap line sits just left of it, under the price; good b-roll for the two Uniswap lines too) | "The curator is paid the same" |

**How it works**

| # | Record | Over the line |
|---|---|---|
| H1 | Landing → Pitch portal: choose the playlist; the price shows 2 USDC | "You pick a curator and pay for their feedback…" |
| H2 | **Uniswap, pay with ETH.** On the landing's pitch form, step 04 "Pay with": pick **ETH**; the panel shows "Uniswap swaps about 0.00065 ETH into 2 USDC first", and the button reads "Swap … ETH, then pay". Press it: the wallet first confirms the swap (a transaction), then signs the USDC payment. A few seconds later the receipt shows a first step, **"Paid with ETH: 0.00064 ETH, swapped on Uniswap into 2.00 USDC"**, and "paid as … ETH via Uniswap" under the amount; its proof link opens the swap on Basescan. Backup if anything fails: the live swap from 2026-12-05, <https://sepolia.basescan.org/tx/0xf45992b99252cb5c5759ed8eb3e012ca2069a6887b2ce93e91646f35cee0d3ff> | "Rather pay in ETH? Uniswap swaps it…" |
| H3 | `/curator`, your playlist card: open the **"Get paid in"** select and show ETH, with the note under it ("swapped on Uniswap… paid in USDC instead") | Use under the new curator line, or as b-roll |
| H4 | `/curator`: the waiting review card with its clock and "You get, either way" | "The curator has seventy-two hours" |
| H5 | Accept the first review with a short note → the confirmation. Then refresh the Spotify playlist so the track appears | "If they like it, they add the track…" |
| H6 | Decline the second review: type slowly so the word counter passes 20, then submit | "If it's not for them, you still get their feedback" |
| H7 | **The artist's side: "Your submissions".** Back on the landing as the artist (wallet connected, or paste `0x9473…d2A7`), scroll under the pitch form to "Your submissions": every review this wallet paid for, with status chips, one **Accepted**, one **Declined · feedback**, any others **In review**. Click the declined one: its full receipt opens above with the curator's feedback | "If it's not for them, you still get their feedback" (and the optional "Every review you pay for…") |
| H8 | Basescan, the accept from H5 (or the earlier one: <https://sepolia.basescan.org/tx/0x67f62b26d378638feb5bcbab0fb62df8cc1680a3d31edc522e7a66f854442171>), **Logs** tab: `ReviewDecided` with 1.8 USDC curator / 0.2 fee, then `CuratorPaidInToken` with the ETH paid out | "The curator keeps ninety percent…" and the new curator line |
| H9 | The landing's live counters, or the v4 contract: <https://sepolia.basescan.org/address/0x299746f107AB720EF2409fD413AC349Bf9D65997> | "Every payment is public…" |

The refund on silence has no screen, because it takes 72 hours. Use motion graphics there (below).

**Close**

| # | Record | Over the line |
|---|---|---|
| C1 | Terminal: `npm run agent:buy` end to end, sped up 2–3× in the edit | "…your agent can get your music heard while you sleep" |
| C2 | Landing: the closing banner | Final line |

## Motion graphics and b-roll (for the other chat)

Use them where there's nothing real to film: the competitors, the refund, the money's path, and the close.
Anything that looks like Pitch402's own screens stays a real screen recording.

| Where | Idea |
|---|---|
| Problem | Groover: "€2 paid → €1 to the curator". A 7-day clock runs out → "credits", not cash. SubmitHub: "refund: credits", "curator's cut: not published". Then a login form with "Agents: ✕" |
| Solution, refund line | A 72-hour clock runs out; USDC flies back into the artist's wallet |
| How it works, Uniswap | The money's path, left to right: **ETH → Uniswap → 2 USDC → escrow → curator's 1.8 → Uniswap → ETH**, with the **0.2 fee** dropping off in USDC. One line under it: "USDC inside, any side outside". A refund arrow goes back as USDC |
| Close | "Clear price. Real refund. Public record." as three beats, then the logo and pitch402-hackathon.vercel.app |

## Claims to keep exactly as written

- **What is sold:** the curator's feedback. Adding the track to the playlist is the curator's choice
  when they like it. Never say "pay for a placement", "get on playlists" or "paid playlist pitching".
  "Accept" and "decline" are fine on screen (they are the buttons); in the voiceover prefer "likes it"
  and "not a fit".
- **Groover:** €2 paid, €1 to the curator, credits after 7 days. That's the only competitor split we can
  cite. Never say "other platforms pay 50%". No number for SubmitHub's cut. Use the names in text only,
  no logos.
- **Refunds:** only silence (or a curator passing) refunds. A decline pays the curator.
- **Price:** two USDC by default, set by each curator. There is no "from 1 USDC".
- **Split:** 90% to the curator, 10% to Pitch402, for a yes or a no.
- **Uniswap:**
  - Say "ETH", not "any token": the buyer can pay with ETH, and the curator can be paid in ETH or WETH.
  - Say "swapped on Uniswap"; don't say "Uniswap's API". On Base Sepolia the swap is built from Uniswap's
    onchain contracts, because the Trading API didn't route that chain.
  - Don't read out an ETH amount: testnet prices aren't real prices.
  - The fee and refunds stay USDC.
- Say "onchain", one word. Say "testnet" if asked; never "mainnet".
- Never say "streams", "plays" or "editorial", except to say we don't claim them.

## Links

| What | Link |
|---|---|
| Live site | <https://pitch402-hackathon.vercel.app> |
| Escrow v4 (current) | <https://sepolia.basescan.org/address/0x299746f107AB720EF2409fD413AC349Bf9D65997> |
| Escrow v3 (retired) | <https://sepolia.basescan.org/address/0x36fC2842515CC3C57c4BcAd3F643bd48D1F1596b> |
| Swap: a wallet holding only ETH → exactly 2 USDC | <https://sepolia.basescan.org/tx/0xf45992b99252cb5c5759ed8eb3e012ca2069a6887b2ce93e91646f35cee0d3ff> |
| That wallet paying for a review | <https://sepolia.basescan.org/tx/0xbddadc1d94b807bbcb29ebcb74a9c16c0996e535c5f4706e22ff4e79571884b1> |
| Accept, curator paid in ETH | <https://sepolia.basescan.org/tx/0x67f62b26d378638feb5bcbab0fb62df8cc1680a3d31edc522e7a66f854442171> (`rcpt_638787d04d41454199bd9231a8f0d5e1`) |
| Decline, curator paid in ETH | <https://sepolia.basescan.org/tx/0x2ffc3b754ceccc22e8f348cde474bf57983afe69ab8df7720f3b98f9c69c16a2> |
| Decline feedback (v3) | <https://pitch402-hackathon.vercel.app/api/v1/submissions/rcpt_a851f1bdb24242aa93cc14c304031214> |
| Playlist | <https://open.spotify.com/playlist/5f27qQ2YtUAs0ucq1Mls7B> |

The thumbnail (`public/pitch-thumbnail-v3.jpg`, "ANSWER IN 72H") still fits; upload the same file to
YouTube.
