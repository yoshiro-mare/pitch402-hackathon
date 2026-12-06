# Changelog

Written for: judges and reviewers of the Pitch402 submission.

## Paid feedback, not paid playlist pitching

Reported by the project owner on 2026-12-05: "paid playlist pitching" reads as paying for a playlist spot,
which Spotify forbids. Pitch402 sells a curator's feedback; adding the track is the curator's choice.

| Change | Why |
|---|---|
| README headline, CLAUDE.md, page title and description ([app/layout.tsx](app/layout.tsx)), `llms.txt`, `agent.json`, docs/TECH.md now say "paid feedback from Spotify curators… the payment buys the review, never the playlist spot" | The first line a judge, a link preview or an agent reads should describe what is sold: the review |
| [docs/VIDEO.md](docs/VIDEO.md): voiceover says "pay for their feedback", "if they like it, they add it", "you pay for the feedback, never for the spot"; shot cues follow; a claim rule on what is sold | The video is the first thing most judges see |

## HashKey Chain Testnet removed; Base Sepolia only

| Change | Why |
|---|---|
| `hsk-testnet` deleted from `config/pitch402.config.ts`; `NetworkId` is now `base-sepolia` only | It never settled (no facilitator, no verified stablecoin) and the product does not use it; it was clutter in the console's network step |
| Console, `/agents`, quote, `/llms.txt` and `/.well-known/agent.json` list Base Sepolia only; `?network=hsk-testnet` now returns `400 invalid_network` | One source of truth: everything reads the network list from config |
| HashKey text dropped from README, docs/TECH.md, CLAUDE.md and the API smoke test | No claims about a network we do not offer |

## Uniswap mark on the landing

| Change | Why |
|---|---|
| Uniswap's icon (22px, rounded like an app icon, [public/uniswap-logo.png](public/uniswap-logo.png), from the file the project owner supplied) leads the "Rather pay in ETH?" paragraph under the price | Names the integration where it changes how you pay, small enough not to compete with the headline or the split figure |

## Closing banner: what Pitch402 sells

| Change | Why |
|---|---|
| Under "A fair hearing for every track…": "We do not sell streams or Spotify's algorithm. We sell a public, machine-payable review." and "The value: a rail that labels, managers, curators and musicians can reuse to promote music on playlists, with transparency and efficiency." | The project owner's words, for the last screen of the page and the video's close (C2) |

## Hero receipt: a v4 review

| Change | Why |
|---|---|
| The landing's hero card now shows `rcpt_638787d04d41454199bd9231a8f0d5e1`, a PitchEscrow v4 accept whose curator was paid in ETH, and says so: "curator paid 1.8 USDC as 0.00055 ETH via Uniswap" ([app/HeroReceipt.tsx](app/HeroReceipt.tsx)). Snapshot fallback updated to match; the hash check still runs on the card | It showed the retired v3 example (reported by the project owner before recording the demo) |

## Receipts show a payment made with ETH

Reported by the project owner on 2026-12-05: after the first live "pay with ETH" from the pitch form, the
receipt said "Paid 2.00 USDC". True for the escrow, which only ever holds USDC, but it hid that the
artist paid in ETH.

| Change | Why |
|---|---|
| `POST /api/v1/submissions/{id}/funding {"tx_hash"}` ([route](app/api/v1/submissions/[id]/funding/route.ts), [lib/funding.ts](lib/funding.ts)): records the Uniswap swap that funded the payment, as `payment.funding` on the submission (`paid_with`, `amount_in`, `usdc_out_atomic`, `swap_tx_url`) | The swap and the x402 payment are separate transactions, so the server never saw the swap |
| Checked onchain by outcome: the tx succeeded, ETH went into the Universal Router (WETH `Deposit` to the router), at least the price in USDC reached the payer, within 30 minutes before the payment; one swap funds one review (unique index). ETH spent = wrapped − unwrapped back | The first live swap came from MetaMask's EIP-7702 smart account: a relayer sent it to the DelegationManager, so `from` was not the artist and `to` was not the router. Checking the sender would have refused a real payment |
| The pitch form and `agent:buy --pay-with ETH` post the swap after paying, retrying while settlement lands | Both ways of paying with ETH end with the same receipt |
| Receipt: a first step "Paid with ETH · 0.00064 ETH, swapped on Uniswap into 2.00 USDC" linking the swap, and "paid as … ETH via Uniswap" under the amount; "Your submissions" marks the row "(paid in ETH)" | What the artist actually did, with proof |
| **Migration `008_payment_funding.sql`**: `spots.funding jsonb`. Until it runs, the endpoint answers `503 migration_pending`; reads are unaffected | Owner runs migrations |

Verified locally against Base Sepolia: the real swap `0x0506…cc52` for `rcpt_44cf…` passes every check (stopped
at the missing column, as expected before 008); a faucet transfer (`swap_not_uniswap`), another wallet's
swap (`swap_too_small`) and an earlier review (`swap_not_for_this_payment`) are refused.

## Pitch form: one story when paying with ETH

| Change | Why |
|---|---|
| With ETH chosen, the button reads "Connect wallet & pay in ETH", the note under it says "Needs Base Sepolia ETH… confirm the Uniswap swap, then sign", and a connected wallet shows its ETH balance and "You pay about 0.00064 ETH" | The step-04 hint said ETH while the checkout still said "Needs Base Sepolia USDC… no gas" (reported by the project owner) |
| Step-04 hints rewritten in plain words: "You pay in ETH. Your wallet does two steps…" / "You pay in USDC… signs once" | The old hint was accurate but hard to read |

## Pay with ETH always swaps; video shot for "Your submissions"

Decided with the project owner on 2026-12-05.

| Change | Why |
|---|---|
| `pay_with=ETH` now always swaps the **whole** price into USDC, whatever USDC the wallet already holds. `needed` is always `true`; `usdc_balance_atomic` is still reported ([lib/uniswap.ts](lib/uniswap.ts) `fundingPlan`). Same for the pitch form and `agent:buy --pay-with ETH` | Choosing ETH should mean paying in ETH. Before, a wallet holding USDC got "no swap needed" and paid in USDC, which surprised the owner in a live test |
| Wording updated where it said "the missing USDC": quote route, `llms.txt`, `skill.md`, `agent.json`, the agent script, README, [docs/UNISWAP.md](docs/UNISWAP.md), the landing ("Rather pay in ETH?") | Every description matches the new behaviour |
| [docs/VIDEO.md](docs/VIDEO.md): new shot H7, "Your submissions" with one accepted and one declined review, opened to the feedback; an optional script line; setup now uses the two reviews already paid from the artist wallet | The artist's side of a decision, on camera |

Verified locally against Base Sepolia: wallet `0x9473…d2A7`, holding 15 USDC, gets `needed: true`, a 2 USDC
swap for about 0.00064 ETH, to the Universal Router.

## Artists can follow every submission they paid for

Reported by the project owner on 2026-12-05: after paying, the receipt on screen was the only way to see a
review; a second track, or a page reload, lost it.

| Change | Why |
|---|---|
| `GET /api/v1/submissions?payer=0x…` ([route](app/api/v1/submissions/route.ts), `listByPayer` in [lib/store.ts](lib/store.ts)): every review that wallet paid for, newest first, each in the same shape as `GET /submissions/{id}` | One call for an artist or an agent that lost an id. Matched on the settled `payer` (the wallet that signed the payment), case-insensitive, not the self-declared `buyer` field, so nobody can fill someone else's list |
| No sign-in | The payer, amounts and escrow transactions are public onchain, and each submission is already public by id. The list adds nothing that wasn't readable |
| "Your submissions" panel under the pitch form ([app/MySubmissions.tsx](app/MySubmissions.tsx)): fills in from the connected wallet, or paste any address; status, playlist, price, deadline or decision date; "Open" shows the full receipt above it. Reloads after each purchase | The artist's dashboard, without accounts |
| Listed in `llms.txt`, `skill.md`, `agent.json`, README and CLAUDE.md | Agents learn it where they learn the rest |

Verified against production data: wallet `0x9473…d2A7` lists its 3 reviews (2 in review, 1 v2 placement),
lowercase input included; `?payer=bad` answers `400 invalid_payer`, no payer `400 payer_required`.

## Pitch portal: pay with ETH from a browser wallet

| Change | Why |
|---|---|
| Step 04 "Pay with" in the pitch form: USDC (default) or ETH. With ETH the page asks the quote for `pay_with=ETH&payer=…`, shows the ETH it costs, sends that Uniswap swap from the buyer's wallet, waits for it, then signs the USDC payment as before ([app/Demo.tsx](app/Demo.tsx), [app/wallet.ts](app/wallet.ts) `sendFundingSwap`) | The landing said an artist could pay with ETH, but only the agent and the API could. Same flow as the agent: the swap pays the buyer's wallet, x402 still settles a signed USDC payment |
| The page refuses a swap not aimed at the Universal Router, not on Base Sepolia, or above 0.01 ETH | The same checks the agent makes; a bad quote fails before the wallet is asked |
| A wallet that rejects the signature now reads "You rejected the request in your wallet. Nothing was charged." | x402 wrapped the wallet's error, so the raw viem text was shown |

## Landing mentions Uniswap

| Change | Why |
|---|---|
| Pricing section: "Only hold ETH? Uniswap swaps it into exactly the price before you pay. Curators can be paid in ETH too, swapped on Uniswap in the same transaction as their decision. The fee and refunds stay in USDC." with a link to [docs/UNISWAP.md](docs/UNISWAP.md) | The video now shows Uniswap; a judge arriving from it should find it on the site, next to the price it changes |
| Agents step 02 adds `pay_with=ETH` on the quote | Where an agent reads how to pay |

## Demo video script updated for Uniswap and escrow v4

| Change | Why |
|---|---|
| [docs/VIDEO.md](docs/VIDEO.md) now holds the project owner's own script (corrected), with two new lines: pay with ETH through Uniswap, and curators paid in ETH in the same transaction as their decision | The previous script predated the Uniswap work and was too technical for the video |
| New shot list: the live `pay_with=ETH` quote and swap, the "Get paid in" select, `ReviewDecided` then `CuratorPaidInToken` on Basescan, the v4 contract | Every shot is something real on Base Sepolia; the demo playlist already pays in ETH |
| Motion graphics brief and claim rules (Groover only, "ETH" not "any token", no ETH amounts read aloud) | The graphics are made in a separate chat and must not contradict the product |

## Uniswap end to end on production

Run on <https://pitch402-hackathon.vercel.app> against PitchEscrow v4 on 2026-12-05. Each step checked
on the chain, not by the API's word.

**Pay with ETH.** A fresh wallet holding only ETH, no USDC (`0xabb7…0DFe`):

| Step | Evidence |
|---|---|
| Funded with 0.003 test ETH, 0 USDC | [tx](https://sepolia.basescan.org/tx/0x62f43977b70f4341a3b2f8280d696ea5882398de2c96143037180c1827fdbab0) |
| `GET /quote?next=1&pay_with=ETH&payer=…` returned `needed: true`, 2 USDC for 0.000616 ETH, `provider: uniswap_v3_onchain` (no API key on Vercel; the API was not routing Base Sepolia anyway) | quote response |
| Sent the quoted Universal Router transaction: the wallet then held exactly **2.000000 USDC** | [tx](https://sepolia.basescan.org/tx/0xf45992b99252cb5c5759ed8eb3e012ca2069a6887b2ce93e91646f35cee0d3ff) |
| Paid the 402 with that USDC into v4: `rcpt_cc4906fc85194e43a75c1060fbbc18b6`, pending review | [tx](https://sepolia.basescan.org/tx/0xbddadc1d94b807bbcb29ebcb74a9c16c0996e535c5f4706e22ff4e79571884b1) |

**Curator paid in ETH.** The demo playlist's curator set "Get paid in: ETH" through
`PATCH /api/v1/curator/playlists/demo` (wallet sign-in):

| Step | Evidence |
|---|---|
| The Privy agent paid 2 USDC for `rcpt_638787d04d41454199bd9231a8f0d5e1` with `--pay-with ETH`; it already held USDC, so the quote said `needed: false` and no swap ran | [tx](https://sepolia.basescan.org/tx/0x64d6096deadc9f3bf5887a482056c1294f950e879887911f84ec78ba6bf1c015) |
| Curator accepted. One transaction: `ReviewDecided` (1.8 USDC share, 0.2 USDC fee, feedback hash) then `CuratorPaidInToken` (native ETH, 1.8 USDC in, **550,810,012,266,353 wei** out). Curator's ETH balance rose by exactly that; escrow back to 0; track added on Spotify | [tx](https://sepolia.basescan.org/tx/0x67f62b26d378638feb5bcbab0fb62df8cc1680a3d31edc522e7a66f854442171) |
| Curator declined the ETH-funded review above with 40 words of feedback and fit 2: paid the same way, **550,821,329,914,369 wei** of ETH | [tx](https://sepolia.basescan.org/tx/0x2ffc3b754ceccc22e8f348cde474bf57983afe69ab8df7720f3b98f9c69c16a2) |

| Change | Why |
|---|---|
| [agent/allow-escrow.ts](agent/allow-escrow.ts) now moves only the payment-signing rule | Found in this run: it rewrote every rule with a `to` condition, which would have pointed the new Uniswap rule at the escrow. Caught before it ran |
| The Uniswap policy rule's name is shorter | Privy refuses rule names of 50 characters or more |
| The agent's policy: pay rule now limited to v4; swap rule to Universal Router 2.1.2, chain 84532, ≤ 0.01 ETH | Applied with `allow-escrow` and `npm run agent:allow-uniswap` |
| [README.md](README.md): the live transactions above, the Uniswap env vars, a "pay with ETH" step in Try it, and an honest limit on testnet liquidity | The README is where judges start; it described the code but not yet the live run |

## Uniswap, part 2: curators paid in the token they choose (PitchEscrow v4)

Decided with the project owner on 2026-12-05: deploy v4 now; the choice is per playlist, next to the
payout wallet. Design and evidence: [docs/UNISWAP.md](docs/UNISWAP.md#get-paid-in-what-you-want).

| Change | Why |
|---|---|
| **PitchEscrow v4** [`0x2997…5997`](https://sepolia.basescan.org/address/0x299746f107AB720EF2409fD413AC349Bf9D65997) ([deploy tx](https://sepolia.basescan.org/tx/0xd6463f81ca46baebebd481321982eabc30d539e3cb9b44f3f9af5840006bfa09)): `decideWithSwap(id, accepted, feedbackHash, {tokenOut, minOut, routerCalldata})`. Same checks, fee and `ReviewDecided` as `decide`; then the curator's share goes through Uniswap Universal Router 2.1.2 | A curator can be paid in ETH or WETH without Pitch402 holding their money or trusting a price feed |
| The contract checks outcomes, not calldata: USDC spent ≤ the share, the curator's `tokenOut` balance rose by ≥ `minOut`, held funds untouched, every approval (Permit2's too) back to zero. Any failure pays the full share in USDC (`PayoutSwapFailed`), with 150k gas reserved for that | The calldata comes from a server and a router; the contract only has to be sure of what happened. A swap can never block, delay or shrink a payout |
| `ReviewDecided` unchanged; new `CuratorPaidInToken(id, curator, tokenOut, usdcIn, amountOut)`. v3 retired with nothing open (0 in progress on production), listed in `ESCROW_DEPLOYMENTS` | The public curator record and the feedback-hash checks read v4 exactly like v3 |
| 148 Foundry tests (46 new for swaps, with a router that overspends, underpays, reverts, burns gas, reenters, pays the wrong recipient; invariants with a randomly misbehaving router) and 5 fork tests against Base Sepolia's real pools | The new function moves money to a third-party contract; it is tested against every way that contract could misbehave, and against the real one |
| **`payout_token`** per playlist (`USDC`, `ETH`, `WETH`): `PATCH /api/v1/curator/playlists/{id}`, a "Get paid in" select on `/curator`. Migration `007_uniswap_payouts.sql` | Where the payout wallet already lives. An agent key may set it: same wallet, allowlisted tokens, minimum enforced onchain |
| **Decisions** ([lib/review.ts](lib/review.ts) `planPayout`, [lib/escrow.ts](lib/escrow.ts) `decideReviewWithSwap`): share from the fee fixed onchain at open, Universal Router calldata from QuoterV2 less 2%, explicit 800k gas, outcome read from the receipt's events and stored as `escrow.payout` on the submission | Gas is not estimated: estimation would find the cheaper fallback path and the swap would never run |
| Receipt shows "paid as 0.000551 ETH via Uniswap", or that USDC was paid instead | Artists and curators see where the money went |
| Buys answer `503 escrow_not_current` (was `escrow_not_v3`) unless `PITCH402_ESCROW_ADDRESS` is v4; `/api/v1/stats` reports v4 and lists v3 as an earlier contract | Same guard as the v3 switch: no review opens on a contract the server is not deciding on |

Verified on a fork of Base Sepolia against the deployed v4: the server's own calldata paid the curator
exactly the quoted 550,810,012,266,353 wei of ETH for a 1.8 USDC share (0.2 USDC fee, escrow back to
0); an unreachable minimum paid 1.8 USDC instead. `test:trust`, `test:cycles`, `test:feedback` and
`test:api` (pointed at v4) pass.

## Uniswap, part 1: pay with ETH

Decided with the project owner on 2026-12-05, for the Uniswap prize (Continuity track). Full design:
[docs/UNISWAP.md](docs/UNISWAP.md). Feedback to Uniswap: [FEEDBACK.md](FEEDBACK.md).

| Decision | Chosen | Why |
|---|---|---|
| Where Uniswap goes | **At the edges of the escrow only.** Artists and agents pay with ETH; curators are paid in ETH or WETH (part 2). Inside PitchEscrow everything stays USDC | The price snapshot, the 10% fee, refunds and complaints all keep working unchanged. Nothing about "paid the same for yes and no" moves |
| How a buyer swaps | **Into their own wallet, then the usual x402 payment** | x402's `exact` scheme needs the payer's EIP-3009 signature. A swap straight into the escrow would arrive as a plain transfer, with no proof of who paid, and refunds, ratings and complaints depend on that |
| First token | **Native ETH** | No approval, no Permit2 signature: one transaction, and one narrow rule in the agent's wallet policy |
| A v4 hook | **Not built** | One contract, no token, no AMM. A hook would need our own pool and liquidity, and sees the router, not the artist |

| Change | Why |
|---|---|
| **`?pay_with=ETH&payer=0x…` on the quote** ([quote route](app/api/v1/playlists/[id]/quote/route.ts)): `payment.funding` carries a Universal Router transaction that puts exactly the missing USDC in the payer's wallet, the ETH it costs, the route and the provider. `needed: false` when the wallet already holds the price | An agent that holds ETH but no USDC can still buy a review on its own. The quote stays the one place that says what to pay and how |
| **[lib/uniswap.ts](lib/uniswap.ts)**: Uniswap Trading API client, `EXACT_OUTPUT` with swapper and recipient = the payer, `x-universal-router-version: 2.1.2`, `x-agent-info`. Key server-side only (`UNISWAP_API_KEY`). Refuses any transaction not aimed at the Universal Router | The hosted router finds the best route; the address check means a bad answer is never passed on to an agent |
| **[lib/uniswap-router.ts](lib/uniswap-router.ts)**: the same swap built from Uniswap's onchain contracts (QuoterV2, then Universal Router `WRAP_ETH`, `V3_SWAP_EXACT_OUT`, `UNWRAP_WETH` through the v3 USDC/WETH 0.3% pool), used when the API cannot route or no key is set. The response says which (`provider`, `fallback_reason`) | On 2026-12-05 every Base Sepolia Trading API quote failed with `UpstreamTimeoutError` while Sepolia and Unichain Sepolia worked with the same key ([FEEDBACK.md](FEEDBACK.md) #1). The feature should not depend on one service being up |
| **Buyer agent `--pay-with ETH`** ([agent/buy-spot.ts](agent/buy-spot.ts)): sends the swap from the Privy wallet, waits for the receipt, then pays the 402. Checks router, chain and an ETH cap before sending | The whole flow stays hands-off |
| **`npm run agent:allow-uniswap`** ([agent/allow-uniswap.ts](agent/allow-uniswap.ts)): one more Privy policy rule, `eth_sendTransaction` only to the Universal Router on 84532, at most `PITCH402_AGENT_MAX_SWAP_ETH` (0.01) | The enclave-enforced policy stays the real limit on what the agent can do with its money |
| `llms.txt`, `skill.md`, `agent.json`, `.env.example` | Agents learn `pay_with` where they learn everything else |

Verified: on a fork of Base Sepolia, a wallet with 0 USDC and 0.01 ETH sent the quoted transaction and
held exactly 2.000000 USDC after it, having spent 0.000616 ETH with the unspent margin returned
(162,389 gas). Unsupported tokens and a missing payer are refused with `400`; a funded wallet gets
`needed: false`.

## Trust for artists: bad-review complaints, a copy-paste guard, public stats, and the new landing

Decided with the project owner on 2026-12-05, after researching how SubmitHub and Groover accept
curators and handle bad reviews (sources linked on the landing page):

| Decision | Chosen | Why |
|---|---|---|
| Curator vetting | **Labels only** (unchanged): ownership proven by Spotify connect, followers against a 100 minimum, both shown; no gate | SubmitHub (1,000+ followers) and Groover (1,000+ likes, 20+ tracks, refuses over half) gate entry. With few curators on testnet, a gate would empty the marketplace; showing the facts lets artists and agents filter (`?vetted=1`) |
| Bad reviews | **Block before payment, plus signed complaints** | Word counts stop the empty "no"; they do not stop a template or a review of the wrong song. Both competitors handle this by hand and refund credits. We refuse copies automatically and refund upheld complaints in USDC, onchain |
| Contract | **No change** | Holding every payout through a complaint window would make every curator wait 7 days. Upheld refunds come from Pitch402's 10%; a v4 challenge window is the trustless version, deferred |
| Landing copy | Pitch402's version, with a real receipt in the hero and a sourced comparison | Refund on no reply is not unique (both competitors refund credits). What is: cash not credits, a refund nobody can block, 90% to the curator, and feedback provable onchain |

| Change | Why |
|---|---|
| **Copy-paste guard.** A decision whose text is ≥ 0.8 similar (Jaccard, word 3-grams) to feedback the same curator gave before, on any of their playlists, is refused with `400 duplicate_feedback`, before the escrow call. Only texts of 20+ words are compared | The artist pays for a review of their track. Refusing before payment means no refund is ever needed for the most common bad review |
| **Complaints.** `POST /api/v1/submissions/:id/complain` by the paying wallet, signed, once, within 7 days of the decision. Reasons: `copy_paste`, `did_not_listen`, `off_topic`, `abusive`. Disagreeing with a decision is explicitly not a reason | Same no-login, signed-by-the-payer model as rating, so an agent can do it. Excluding "I disagree" keeps the product a review, not a refund-if-no |
| **Rulings.** `POST /api/v1/submissions/:id/complaint/resolve`, operator only. Upholding requires `refund_tx`, checked on Base Sepolia to move at least the price in USDC to the payer, before it is recorded | An upheld complaint is never just a database flag: the refund is on the chain |
| **Suspension.** 3 upheld complaints in 90 days: playlist detail serves `suspended: true` and buys answer `403 curator_suspended` before the 402 | A curator who keeps doing bad reviews stops being paid for them, and no artist is charged on the way |
| **Curator record.** `complaints {filed, upheld, dismissed, open, upheld_last_90_days, suspended}` in `curator_trust`, the public profile and `/curator/me` | Artists see complaints before paying; curators see what artists see |
| **`GET /api/v1/stats`**: v3 reviews decided, accepted, declined, cancelled, expired; USDC paid to curators (after the fee), fees, refunded (escrow plus upheld complaints), held; median response hours; ratings; complaints | The landing's numbers come from the API, not from copy. v2 rows are left out so "paid either way" is not blurred by pay-on-placement history |
| **Migration `006_complaints.sql`**: a `complaint` jsonb column on `spots` with a check on reason and status | One complaint per submission, stored with it. Reads work before the migration runs (no complaint); filing needs it |
| Agent docs (`llms.txt`, `skill.md`, `agent.json`), [docs/REVIEWS.md](docs/REVIEWS.md#bad-reviews-complaints), [docs/TRUST.md](docs/TRUST.md) | Agents learn the complain flow and the stats endpoint from the same places as the rest |
| **Landing rewritten** ([app/Landing.tsx](app/Landing.tsx)): the owner's hero line, then "Pay for a real answer. No answer, your money back."; a real receipt in the hero ([app/HeroReceipt.tsx](app/HeroReceipt.tsx), the live accept `rcpt_1649…`, which recomputes keccak256 of the preimage in the browser and shows ✓ only if it matches); the 90/10 split bar; three points (money back not credits, a no you can use, the real record); live counters from `/api/v1/stats` | Claims on the page are backed by the API or the chain, not by copy |
| **Comparison table, every competitor figure linked to the page that states it** (checked 2026-12-05): SubmitHub 20 words, 72 hours, credits back ([premium credits](https://www.submithub.com/help/QPHgFWDSCm82W7vLJ), [refunds](https://www.submithub.com/help/exLp3hcQpJk5nrMLN)); Groover €1 per feedback of a 2-Grooviz pitch, 7 days, Grooviz back ([Groover in a few words](https://help.groover.co/en/articles/2950583-groover-in-a-few-words)), 15 words ([feedback rules](https://help.groover.co/en/articles/2975304-are-there-any-rules-for-giving-feedback)). SubmitHub's curator share shows "not published", with no number. A row claiming neither competitor has an API was removed | The first draft cited pages by title and two figures did not match their page. A comparison is only worth showing if each cell survives a click |
| `median_response_minutes` in `/api/v1/stats`; the landing shows minutes when the median is under an hour | Found on the first live read: both decisions came within minutes, so the hours figure rounded to "0", which reads as made up |
| Video thumbnail: the sign "INSTANT SLOT" now reads "ANSWER IN 72H" (`public/pitch-thumbnail-v3.jpg`, a new name so cached copies of the old one are not served) | Slots are no longer sold; the promise is an answer within 72 hours or the money back |
| Landing: a two-row comparison right under the hero (nobody answers: credits vs USDC; curator keeps: ~50% vs 90%), replacing the four-label strip | Visitors could not tell in a few seconds why this beats SubmitHub or Groover. The 50% is Groover's (€1 of a €2 pitch); SubmitHub does not publish its split, and the row says so rather than giving it a number |
| Landing and README: "Why agents need this": no account, proof of what was bought, refunds without trust, choice by data | Judges should see why this matters for agent markets, not only that an agent can call it. Each point maps to something the API or the contract already does |
| Landing hero: "Get your music heard and promote it with transparency." and "Pitch your music to a curator. A good review puts your track on their Spotify playlist…" | The user's copy: lead with what the artist does, and with transparency, the thing credits marketplaces can't show |
| Curator desk: a setup guide at the top (sign in, open a playlist, connect Spotify, set price/genres/AI policy, optional agent key), ticked from the API. Connect Spotify has its button there, and takes an existing Spotify playlist link (`spotify_playlist_id`) or creates one. The sign-in page lists the same four steps | Connecting Spotify was only a small button on each playlist card after sign-in, so a new curator could miss it, and then no accepted track can be added. The API already accepted an existing playlist, but the page only offered a new one. The guide says plainly that no Spotify API key is needed, and that on testnet Spotify only lets approved accounts connect |
| `docs/VIDEO.md` rewritten for the new demo: hero line, credits vs USDC and ~50% vs 90%, a curator-setup chapter (connect their own Spotify), a "why agents" chapter, and the shots to prepare | The new video should show what the site now says, and that tracks land on each curator's own playlist, not ours |
| **Complaint UI**: "Report this review" on the receipt, only for the paying wallet, with the reasons, the "disagreeing is not a reason" warning and the ruling once made; complaint pills, counts and a suspension banner on `/curator`; the Pitch portal turns paying off for a suspended curator; `duplicate_feedback` shows inline and keeps the curator's text | Everything the API added is usable without curl |
| Tests: duplicate detection and complaint signatures in `test:feedback`; complaint counts, the 90-day suspension rule and platform stats in `test:trust`; endpoint refusals in `test:api`. The file/rule cycle was also run once against Base Sepolia: a stranger's signature, a wrong reason and an 8-day-old decision refused; a refund tx that pays the escrow instead of the payer, or one atomic unit short, refused; a real USDC transfer to the payer upheld | Pure rules are unit-tested; the API suite checks a stranger's signature is refused on a real decided review, writing nothing |

## v3 end to end on production, and the agent can rate

The first full v3 run on <https://pitch402-hackathon.vercel.app> (2026-12-05), submission
`rcpt_1649b4cde4c94c3785d1e6e127336913`, each step checked against the chain or Spotify, not the API's word:

| Step | Evidence |
|---|---|
| The Privy agent wallet quoted and paid 2 USDC over x402, no human | [payment](https://sepolia.basescan.org/tx/0x861fd6c6481be5d35715d7dd1060289138df46819e495b74b41ecaf485ccd829) |
| Review opened on v3: pending, 2 USDC held, curator `0x6918…17B5`, fee 10% | `getReview(keccak256(submission_id))`, contract balance |
| Curator accepted with a note and fit rating 4. `ReviewDecided`: 1.8 USDC to the curator, 0.2 fee; escrow back to 0 | [payout](https://sepolia.basescan.org/tx/0x1985cb9a9683e2108983e7ad68b3a807afef3902ff826a4e8219de9fb5058733) |
| `keccak256(decision.hash_preimage)` equals the `feedbackHash` in the event | Hashed locally |
| Track added to the curator's Spotify playlist; the kept check read it back: on the playlist, `watching` | Spotify Web API |
| The paying wallet rated the feedback 5/5; a second rating was refused (`already_rated`); the curator's public record shows the review with fit 4 and rating 5, and money balances (8 = 5 paid + 3 refunded) | `GET /api/v1/curators/{id}` |

| Change | Why |
|---|---|
| **The agent wallet's Privy policy gets a second, narrow rule** ([agent/allow-rating.ts](agent/allow-rating.ts), `npm run agent:allow-rating`): `personal_sign` only for messages starting with `Pitch402: I rate the feedback on submission ` and at most 160 bytes. Run with the project owner's approval | The run found that the policy, which allowed only the USDC payment, refused the rating signature, so the documented "an agent can rate on its own" was not true. Checked after: a Sign-In with Ethereum message and an over-length rating message are still refused |
| **`agent/rate-feedback.ts`** (`npm run agent:rate -- --submission rcpt_… --usefulness 4`) signs the exact message the submission asks for and posts it. The buyer script now points to it | Rating is a step of the agent's flow, not a manual curl |

**Decline, run the same day** (`rcpt_a851f1bdb24242aa93cc14c304031214`, a second 2 USDC review):

| Step | Evidence |
|---|---|
| A 4-word decline and a decline without a fit rating were refused (`invalid_feedback`), the submission stayed pending and the escrow still held 2 USDC | Contract balance before and after |
| A 39-word decline with fit rating 2: `ReviewDecided` with `accepted = false` paid 1.8 USDC to the curator and the 0.2 fee, the same as an accept; escrow back to 0; nothing written to Spotify | [payout](https://sepolia.basescan.org/tx/0xbe9f70eb76cb046232a9f36299670259a254dab6a4cd02b0264a429d50719ea9), decoded event |
| `keccak256(decision.hash_preimage)` equals the event's `feedbackHash` | Hashed locally |
| A rating correctly signed by a fresh wallet that did not pay was refused (`not_the_payer`); the paying agent's rating (4/5) was accepted | `POST …/rate` |
| Curator record: 8 reviews, 4 accepted, 4 declined, 2 ratings; 10 USDC reviewed = 7 paid + 3 refunded + 0 held | `GET /api/v1/curators/{id}` |

| Fix found by the run | Why |
|---|---|
| **Error bodies keep their own `code` and `message`.** `lib/http.ts` spread extra fields after them, and the two rating errors carried the text to sign under `message`, so a refused rater saw the rating text instead of "The signature is not from the wallet that paid for this review". The extra field is now `sign_this`, and the helper puts `code` and `message` last so no extra can overwrite them | The receipt card shows `error.message` to the artist |

## v3: the artist pays for a review, and the curator is paid for deciding

Until now a payment bought an outcome. v1 sold numbered playlist spots outright. v2 held the money in
escrow and paid the curator only when they accepted **and** the track was verified on their playlist.
Both are pay-for-placement, which Spotify's rules forbid and SubmitHub calls payola. v2 also made a "no"
cost the curator their fee, a quiet reason to say yes.

v3 changes what is sold. The artist (or their agent) pays a curator a flat price for a **review**.
Within 72 hours the curator accepts, and the track is added to their own Spotify playlist automatically,
or declines with real feedback. **They are paid the same either way.** Silence, or a curator passing,
refunds the artist in full.

### Decisions (2026-12-05, by the project owner)

| Question | Options considered | Decision |
|---|---|---|
| Scope | Spotify plus other platforms (newsletters, X) / Spotify only | **Spotify only.** Prove one market before widening |
| Who gets paid for what | Curator paid on accept only (v2) / paid for any decision | **Paid for any valid decision.** The model SubmitHub and Groover run, and the one Spotify allows |
| Contract | Reuse v2 (`release` on accept, `reject` refunds) / new v3 | **New v3 with `decide(id, accepted, feedbackHash)`.** v2 cannot pay a curator for a no |
| Price | Keep tiers × term multipliers / one flat price per curator | **Flat price per curator**, default 2 USDC. A review is worth the same whatever slot number it gets |
| What a decision must carry | Free text / structured feedback | **Structured:** a decline needs 20+ words and a 1–5 fit rating; an accept needs a 3+ word note. Artists rate the feedback 1–5 |
| Platform fee | 10% / lower | **Keep 10%**, fixed onchain per review |

### Benchmark: what we took from SubmitHub and Groover, and where we go further

Full table and sources in [docs/REVIEWS.md](docs/REVIEWS.md).

| From them | Why |
|---|---|
| Pay for the decision, not the outcome | Removes the incentive to say yes, and keeps the product inside Spotify's rules |
| About 20 words required on a decline (SubmitHub) | A "no" with reasons is what artists are actually paying for |
| A 72-hour deadline with a refund (SubmitHub) | Faster than Groover's 7 days |

| Where Pitch402 goes further | How |
|---|---|
| Refunds in USDC, not platform credits, and they need no platform | `refund(id)` is permissionless after the deadline |
| Feedback that provably was not edited after payment | `keccak256` of the decision text is in the `ReviewDecided` payout event |
| Curator payouts a curator can check | 90% to the curator, fixed onchain per review. Groover's split is about 50%; SubmitHub does not publish one |
| Ratings that cannot be faked | Only the paying wallet can rate, once, with a signature |
| Do curators keep what they accept? | A daily check records whether an accepted track was still on the playlist 7 days later |
| Agent-native | x402 payment, JSON API with next actions, `llms.txt`, `skill.md`, an autonomous buyer |

### What changed and why

| Change | Why |
|---|---|
| **PitchEscrow v3** (`contracts/`): `decide(id, accepted, feedbackHash)` pays the curator minus the fee for either outcome; `cancel(id)` lets the curator or operator refund in full; `refund(id)` is unchanged. `decide` refuses an empty hash and any call after the deadline. `ReviewDecided(id, curator, accepted, feedbackHash, curatorAmount, fee)`. 102 Foundry tests, including invariants | v2 had no way to pay a curator for a no. The hash pins the feedback text the artist reads. `cancel` gives a curator an honest way to pass that costs the artist nothing |
| **One flat review price per playlist** (`review_price`, default 2 USDC). Tiers and term multipliers removed; `?tier=` answers `400 tiers_removed`, `3m`/`1y` answer `400 term_not_offered` | Position pricing only made sense when position was the product. A review takes the same work whatever its slot |
| **Spots became review slots.** Still 100 per 30-day cycle; the number is an id, not a playlist position. Only a pending review carries into the next cycle; decided reviews free their slot when the cycle ends | Slots cap how many reviews a curator is asked for. Paid terms no longer exist, so nothing else needs to carry |
| **Decision rules enforced before money moves** (`lib/feedback.ts`, `FEEDBACK_RULES`): decline 20+ words and a fit rating, accept 3+ words, 2,000 characters max | A curator is never paid for an empty "no" |
| **Onchain first, database second**: `decide` confirms before the status changes | The API never shows a curator as paid when they were not |
| **Accepted tracks are appended** to the end of the curator's playlist. A failed Spotify write leaves the curator paid and offers a free retry: accept again | The decision was made and is paid; the write is a separate step that can be retried |
| **New statuses** `declined` and `cancelled`. v2 `placed`, `rejected`, `completed` and v1 `legacy` stay as history | v2 `rejected` meant refunded; a v3 decline is paid. Separate names keep old records true |
| **Artist rating**: `POST /submissions/:id/rate { usefulness, signature }`, a `personal_sign` by the paying wallet (ERC-1271/6492 supported) | The curator's record should say whether their feedback is worth paying for, and only the payer should say so |
| **Kept check**: the daily cron watches accepted tracks for 30 days; `term_status` reads `watching`, `kept` or `removed` (gone before 7 days). Pitch402 never removes a v3 track | Paying for a decision removes the incentive to accept, but an artist still wants to know whether a curator's yes lasts |
| **Curator record** adds feedback usefulness (after 5 ratings), kept share (after 5 results) and cancellations; `money.paid_to_curator` counts declines | Once a curator is paid either way, these are what show whether they are worth paying |
| **Genres** (up to 5) and **AI policy** per playlist (`open`, `disclosed`, `no_generated`, `no_ai`); buys send `ai_usage`, and a mismatch is refused before payment. Filters `?genre=`, `?ai_usage=` | Fit is the main reason reviews fail. AI-made music is a real and growing share of submissions, and curators deserve a stated rule rather than a surprise |
| **Vetting** shown as facts: ownership proven (Spotify connect refuses playlists the account does not own), followers against a 100 minimum (`PITCH402_MIN_FOLLOWERS`). A label, not a block; `?vetted=1` filters | Follower count is the one audience number Spotify exposes. A small playlist can still be worth a review; the artist decides |
| **Migration 005** (`supabase/migrations/005_pay_for_decision.sql`): new statuses, feedback, rating, AI usage, review price, genres, AI policy, rebuilt slot index and `pitch402_advance_cycle` | The database enforces the new slot and rollover rules, as before |
| **Agent docs**: `llms.txt`, `skill.md` and `agent.json` (3.0.0) rewritten for the review model | Agents read these, not the README |
| **Docs**: new [REVIEWS.md](docs/REVIEWS.md); ESCROW, TRUST, CYCLES, CURATORS, TECH and the README rewritten; CLAUDE.md product rules updated | The old README still said "buying a spot places the track", "no contract" and "no database"; TECH.md described v1 |
| **UI**: the landing explains pay-for-review (one flat price, paid for a decision, silence refunds) and shows the live playlist's genres, AI policy, vetting and curator record; the console drops the tier and term pickers and adds an AI-use select that warns before a payment the playlist would refuse; the receipt shows the decision, feedback, fit rating, the hash with how to check it, the kept status, and lets the paying wallet rate the feedback; `/curator` has accept-with-note, decline-with-feedback (live word count, fit rating) and pass, a free retry for failed Spotify writes, and price, genre and AI-policy settings; `/agents` is rewritten for the new flow | Every screen sold position-priced spots. Copy that said "the curator is paid only on placement" is gone |
| **Autonomous buyer** (`agent/buy-spot.ts`): quotes `?next=1`, sends `ai_usage` (`--ai-usage` or `PITCH402_AI_USAGE`, default `none`), explains the review outcomes and how to rate | Tiers and terms no longer exist |
| **Tests**: `test:feedback` (new, 19 checks: decision rules, the hash, the signed rating), v3 cases in `test:trust` (22) and `test:cycles` (59), and v3 checks in the live API and curator suites. `reset-demo` now blocks only on pending reviews | Each new rule has a check; CI runs the new suite |

### Verification (2026-12-05)

- `forge test`: 102 passed.
- `npx tsc --noEmit` and `npx next build`: clean.
- `npm run test:feedback`, `test:trust`, `test:cycles`: all passed.
- `npm run test:api` and `test:curator` against a local production build (in-memory store): all passed.
- Landing and `/agents` rendered in headless Chrome at 1440px.

### Deployment

| Step | State |
|---|---|
| PitchEscrow v3 on Base Sepolia: [`0x36fC2842515CC3C57c4BcAd3F643bd48D1F1596b`](https://sepolia.basescan.org/address/0x36fC2842515CC3C57c4BcAd3F643bd48D1F1596b) | Deployed 2026-12-05. Read back onchain: `VERSION` 3, owner `0x6918…17B5`, operator `0xB307…9679`, Base Sepolia USDC, `feeBps` 1000, fee to the owner, nothing unallocated |
| `ESCROW_V3_ADDRESS` in config | Set |
| Buyer agent's Privy policy | Payee moved from v2 to v3 with `agent/allow-escrow.ts`; chain, asset and ceiling unchanged |
| **Guard:** buys answer `503 escrow_not_v3` while `PITCH402_ESCROW_ADDRESS` is not the v3 contract | Added. Without it, a server still pointed at v2 would open reviews the v2 contract can never decide, and artists would wait 72 hours for a refund. Nothing is charged while it is refusing |
| `PITCH402_ESCROW_ADDRESS` on Vercel, and migration 005 | Done by the project owner |

## Design: the live console uses the same pieces

The landing's live console (the "Pitch a track" section) was the last screen still on its own styles. It now uses `app/ui.tsx`, the shared pieces the curator desk and the receipt card already use.

| Change | Why |
|---|---|
| **A checkout layout.** On the left are three numbered steps (your track, pick a price, term and network). On the right is a sticky "Your order" panel with the slot number, the total, chips for tier, term and network, and the buy button. On screens narrower than 880px the panel moves below the steps. | The buyer can see what they are about to pay while making the choices. |
| **Price tiers as tiles** with the landing's tier colours, the spot range, the price and how many spots are left. Sold-out tiers are greyed out and cannot be picked. | These match the price grid on the landing, so the colours mean the same thing on both. |
| **Network as two buttons** ("Base Sepolia · settles live", "HashKey Chain Testnet · no facilitator"). | They state plainly that only Base Sepolia settles. |
| **The raw 402 reply** is shown in a panel with key/value rows and the JSON below. The agent links are shown as buttons. The old one-off styles were removed. | It is the same data in the same type system as the rest of the site. |
| **Side padding** now uses the landing's gutter. | On phones the console touched the screen edges. |

Nothing changed in the payment logic. Checked in headless Chrome at 1440px and 390px wide.

## Design: the curator desk and the receipt share the landing's identity

The landing page has a clear visual language. The curator dashboard and the post-payment receipt had drifted from it: sentence-case bold labels, mono mixed into normal text, rounded 6–8px corners, and plain data lines. The project owner chose the scope and the two main patterns.

| Change | Why |
|---|---|
| **`app/ui.tsx`: shared pieces taken from the landing.** Eyebrows (small uppercase mono), uppercase display titles, numbered sections, panels with 2–4px corners, the landing's button styles, chips, status pills, stat tiles, fields. One rule: Archivo for words people read, JetBrains Mono only for data and labels. | One set of parts keeps every screen in the same voice. |
| **Curator desk** (`/curator`): the landing's header and footer; a title that says what needs doing ("1 to review"); the public record as stat tiles (in review, accepted, rejected, expired, earned net, refunded); each review as a card with album art, tier-coloured spot chip, what the curator gets after the fee, a countdown and the two buttons; recent decisions with status pills and transaction links, open when nothing is waiting; tier prices edited inside tiles coloured like the landing's price grid. | The owner chose rich review cards and stat tiles. A curator should see the song, the money and the clock at a glance. |
| **Signed-out curator page** explains the three steps (artist pays, you decide, escrow settles) with the fee read from the contract. | The page is now linked from the landing, so it has to stand on its own. |
| **Receipt card** (`app/ReceiptCard.tsx`): the song and the amount, then four steps (paid, held in escrow, curator decision, on the playlist), each with a link to its proof. While the review is open it re-reads the submission every 15 seconds, so the artist sees the decision arrive. | It was a plain list of fields; the review's progress was not visible. |

Checked by rendering the pages in headless Chrome at 1440px and 390px wide, signed in as the demo curator, including an open review and the in-review, placed and rejected receipt states.

## Choose your wallet, and find the curator sign-in

| Change | Why |
|---|---|
| **A wallet picker for buying a spot and for curator sign-in.** Installed browser wallets announce themselves (EIP-6963) and the site lists them: MetaMask, Rabby, Rainbow, Coinbase Wallet and any other that supports the standard. With one wallet installed it is used directly; with none, `window.ethereum` is the fallback. The last one used is listed first. | The site used `window.ethereum`, which belongs to whichever extension claims it. With Rabby installed, every sign-in and payment went to Rabby and MetaMask could not be chosen. |
| **"Use another wallet"** under the buy button once a wallet is connected. | A buyer who connected the wrong wallet can switch without reloading. |
| **"Curator sign-in" in the landing page header and "curators" in the footer**, both linking to `/curator`. | The curator dashboard existed but nothing on the site led to it. |

Only browser-extension wallets are listed. Mobile wallets over WalletConnect are not supported yet.

## The fee shown by the API is read from the contract

| Change | Why |
|---|---|
| **Each submission's `escrow.payout_on_accept` uses the fee fixed onchain for that review**, `getReview(review_id).feeBps`, read with one multicall for a whole queue and cached (it never changes). | The API used `PITCH402_PLATFORM_FEE_BPS` from the server's environment. If the owner changed the fee onchain, every split the API showed would be wrong until someone edited the env. It was also wrong for old reviews: v1 reviews were shown a 10% fee they never paid. |
| **Reviews from the retired v1 contract** get that contract's rate (0), found by reading which contract their open transaction called. | `getReview` on the current contract knows nothing about them. |
| **Reviews not yet opened, `agent.json` and `llms.txt` show the contract's current `feeBps()`**, cached for a minute. | That is the rate they will get when they open. |
| **New field `fee_source`**: `review`, `contract`, or `config`. Env is now only a fallback when the chain cannot be read, and is labeled as such. | An agent can tell an onchain fact from a configured guess. |

Checked against Base Sepolia with the production data: the two v1 reviews show 0 bps (1 USDC to the curator), the v2 reviews 1000 bps (0.9 / 0.1), all `fee_source: review`; `agent.json` shows 1000 from `contract`.

## The curator test cleans up after itself

| Change | Why |
|---|---|
| **`scripts/curator-flow.mjs` deletes the playlist and two curator accounts it created**, in a `finally` block so a failed check still cleans up. It works through the database (service role key from `.env.local`), not a public API. | Each production run left a `flow-…` playlist and curator accounts on the live site, where they showed up in the public playlist list and curator profiles. |
| **Guards before every delete.** The playlist is deleted only if it has no submission; a curator only if it owns no playlist and no submission pays to its wallet. Only ids from this run are touched. If the playlist is not in the configured database, nothing is deleted. | Deleting a playlist cascades to its submissions, which are curator records linked to escrow transactions. A test must never erase one. |
| **No delete endpoint was added.** | A public "delete playlist" would need a race-proof database guard (a migration) so a purchase in flight cannot be erased. Test cleanup does not justify new public surface. |

Run on production: all checks passed, then the playlist and both curators were deleted; `demo` and the demo curator remained.

## Curator queue shows song names

| Change | Why |
|---|---|
| **`GET /api/v1/curator/submissions` fills `track`** (name, artists, album, link) on every item. Each distinct track is looked up once from the Spotify catalog, a few at a time, through the existing short cache. | The queue served `track: null`, so the dashboard showed `spotify:track:…` ids instead of songs. A curator deciding on a paid review should see what they are reviewing. |
| **One helper, `lookupTracks`, in `lib/spotify.ts`**, now also used by `GET /api/v1/submissions/{id}`. | The single-submission route already resolved the title; both now share one path. |
| **A title Spotify cannot return right now leaves `track: null`** and the dashboard falls back to the URI. | The queue must not fail because one lookup did. Titles are resolved on read and never stored: a song name is not part of the payment record. |

Checked against the production database: the demo curator's 6 submissions all show their title and artist.

## Cleanup: test data removed from production

Removed the 4 `flow-…` playlists and 8 unnamed curator accounts that `scripts/curator-flow.mjs` created during production test runs. None owned a submission, so no curator record or onchain-linked row was touched. `demo` and the demo curator remain.

## Build: fonts are committed to the repo

| Change | Why |
|---|---|
| **Archivo and JetBrains Mono are now variable woff2 files in `app/fonts/`**, loaded with `next/font/local` instead of `next/font/google`. Latin subset, from Fontsource, SIL Open Font License 1.1 (license files alongside). | `next/font/google` downloads the font files from Google during `next build`. On 2026-12-04 that download failed in CI (run 47377456066, the step 5 commit) and the build failed with `Module not found`, though the code was fine; the next run of the same code passed. With the files in the repo, builds in CI, on Vercel and locally need no network for fonts. |
| The page looks the same. | Same two families, same weights (each file covers its whole weight range), still served from our own origin with `display: swap`. |

## v2, step 5: curator trust signals

An artist pays a curator for a review, and before paying they should know how this curator treated the
artists who paid before. Until now the API showed only follower counts. Step 5 publishes each curator's
record and links every number to the escrow transactions behind it. The full design is in
[docs/TRUST.md](docs/TRUST.md).

### Decisions, made before building

| Question | Decision | Why |
|---|---|---|
| Which signals? | Acceptance rate, response time, money record | What an artist risks: being ignored, waiting, or needing a refund. Term keeping stays on each submission rather than in an aggregate |
| Source? | Pitch402's database, every review linked to its escrow transactions | Fast, and each counted review can be checked onchain |
| Small samples? | Raw counts always; rates after 10 decided reviews, "New curator" before | 1 accepted out of 1 must not read as "100%" |
| Where? | Public profile API, a block on playlist detail and quotes, the curator dashboard | Agents see it at the moment they decide to pay; curators see what artists see |

### What changed and why

| Change | Why |
|---|---|
| **`GET /api/v1/curators/{id}`** (account id or wallet, no auth). Counts, rates, median response time, expiry share, USDC reviewed/released/refunded/held, the 25 most recent reviews with escrow links, and a `verify` block naming every escrow contract and its events. | A public, checkable record. An agent can recompute the money record from chain events without trusting Pitch402. |
| **`curator_trust` on playlist detail and quotes.** | The record sits in the same response an agent reads right before paying. |
| **`public_trust` on `/curator/me` and a "Your public record" panel on the dashboard.** | Curators see exactly what artists see, including that letting reviews expire counts against them. |
| **Expiries are their own number, not rejections.** Acceptance = accepted ÷ (accepted + rejected); `expired_share` = expired ÷ (decided + expired). | A curator who ignores reviews should not look the same as one who reads and declines them. |
| **Each escrow deployment is listed with its own release event.** | v1 had no fee, so its `ReviewReleased` has a different signature. A recompute that knows only the v2 event misses v1 releases. Ours did, the first time. |
| **`reset-demo` no longer deletes reviewed submissions.** It closes placed ones as `completed`, recording the reason, and refuses to run while a review still holds escrowed money. | A demo reset must not erase a curator's record or let it drift from the chain. |
| **`npm run test:trust`: 13 checks in CI.** The curator flow gains 8 checks and the smoke test 4. | Counting rules, the threshold, medians, and money that always balances. |

No contract change and no database migration.

### Verification

- `npm run test:trust` passes all 13 checks. `test:cycles` (42), `test:api` and `test:curator` all
  pass on the in-memory store.
- On the live Supabase data, the demo curator's profile shows 5 counted reviews: 2 accepted, 3
  rejected, 2 USDC released and 3 refunded. It is labeled "New curator" with no rates.
- **Onchain recompute**, from PitchEscrow events on both contracts through the public Blockscout API:
  8 reviews opened, 2 released, 6 refunded, 0 still open. Every review the profile counts matches its
  events. The chain has 3 more refunded reviews: step 1 test runs on v1, made with the in-memory store,
  so they have no database row. Their money is back in the paying wallet. This is documented in
  TRUST.md as the one way the record can differ: the database can show less than the chain, never
  more.
- Production (commit `14cd140`): `test:api` and `test:curator` pass. `GET /api/v1/curators/cur_demo`
  is served, and the demo quote carries `curator_trust` (label `new`, 2 accepted, 3 rejected, 3 USDC
  refunded).

## v2, step 4: cycles with real lengths, rollover, term checks and a waitlist

Three product rules in the spec were not built:

- "When 100 spots are filled, close buys and open next-cycle waitlist."
- "3m/1y reservations roll into the next cycle."
- An accepted track should stay up for the term the artist paid for.

Until now a cycle was only a number, a term changed only the price, and a full playlist answered
"waitlist not implemented". The full design is in [docs/CYCLES.md](docs/CYCLES.md).

### Decisions, made before building

| Question | Decision | Why |
|---|---|---|
| When does a cycle end? | A fixed 30 days from when it opens | Predictable terms that match the prices: 3m = 3 cycles, 1y = 12 |
| When is a 3m/1y curator paid? | All at verification, as before | No contract change; PitchEscrow stays as tested and deployed |
| What if a curator removes a track early? | A daily re-check and a public flag; no money moves | Honest enforcement without new refund paths; the flag stays on each submission's public record |
| How does the waitlist work? | Free to join; waitlisted wallets get the first 24 h of the next cycle, paying through x402 | No money held for a place in line, so nothing to refund |

### What changed and why

| Change | Why |
|---|---|
| **Cycles are 30 days, from `cycle_started_at`.** Every read moves a playlist to its current cycle; an idle playlist jumps straight there. | Ending a cycle needs no scheduler, so a missed cron run cannot leave a cycle open past its end. |
| **Terms have lengths: 1, 3 and 12 cycles.** A term starts in the cycle where the placement is verified. Quotes show `term_ends_at_if_placed_now`. | "3m" and "1y" now mean something. A late-cycle buyer sees how much time they get before paying. |
| **3m/1y placements roll over, keeping their spot number.** Reviews still running roll over too. A spot is held per `holds_cycle`; the receipt keeps the `cycle` it was bought in. | The rollover rule in the spec. The one-holder-per-spot unique index now uses `holds_cycle`, so the database also blocks reselling a rolled-over spot. |
| **New status `completed`.** At term end the spot frees up, and the daily sweep takes the track off the curator's playlist. | A paid term has an end. Without this, every track ever placed would stay on the playlist. |
| **Daily term check.** The cron reads each curator playlist once and records whether every live placement is still on it. The first miss sets `removed_early_at`, which is never cleared. `POST …/verify` on a placed submission runs the check on demand. | Enforces the term with what we can verify: Spotify itself. The escrow released at verification, so the result is a public record rather than a clawback. |
| **Next-cycle waitlist.** `POST/GET /api/v1/playlists/{id}/waitlist`. A full cycle answers `409 cycle_full` with the join action. During a new cycle's first 24 h, only waitlisted wallets can buy (`409 waitlist_priority` for others, refused before settlement). | The waitlist rule in the spec. Free entry means no escrow and no refunds. Matching on the wallet that signs the x402 payment means a waitlist entry cannot be used by anyone else. |
| **Cycle changes are atomic in Postgres.** `pitch402_advance_cycle` locks the playlist and rolls everything over in one transaction. An insert trigger refuses a sale into an ended cycle (`409 cycle_changed`, nobody charged). | Two servers, or a buyer and a cycle boundary, cannot interleave into a double-sold spot. |
| **Cycle info everywhere.** `cycle_info` on playlists and quotes, `term_status` on submissions. The dashboard shows the cycle end and flags early removals. llms.txt, skill.md and agent.json describe the rules. | Agents and curators can read the rules from the API instead of guessing. |
| **`npm run test:cycles`: 42 checks, run in CI.** It covers rollover, completion, multi-cycle jumps, waitlist join and priority, and the buy, quote and waitlist routes on a full 100-spot cycle. | The rules need sold spots to test, and CI cannot pay. The test drives the real store and route code with no payment. |

No contract change, so no redeploy. PitchEscrow stays at `0x80E20fCa66bd62E5872d98109715260993EDdb13`.

### Deployment

| | |
|---|---|
| Database | [supabase/migrations/004_cycles_waitlist.sql](supabase/migrations/004_cycles_waitlist.sql). Safe to run before the new code deploys: the trigger fills `holds_cycle` for inserts from the old code. Existing playlists start their 30-day cycle when it runs. |
| Config | `CYCLE_DAYS`, `TERM_CYCLES`, `WAITLIST_PRIORITY_HOURS`, `WAITLIST_MAX` in `config/pitch402.config.ts`. No new env vars are required. `PITCH402_CYCLE_MINUTES` and `PITCH402_WAITLIST_PRIORITY_MINUTES` are for testing only. |

### Verification

- `npm run test:cycles`: 42 checks pass on the in-memory store.
- `npm run test:api` (37 checks, 9 new for cycles and the waitlist) and `npm run test:curator` pass
  against the app.
- `npx tsc --noEmit` and `npx next build` pass. Contracts unchanged.
- Supabase, after migration 004 was applied on 2026-12-04: `test:cycles -- --supabase` passes 33 checks
  against the live database, with a throwaway playlist that is deleted afterwards. The extra check shows
  the insert trigger refusing a sale into a cycle that already ended. Existing playlists started cycle 1
  at 2026-12-04 15:24 UTC, so it ends 2027-01-03.
- Production (commit `d4dbd44`, Supabase store): `test:api` and `test:curator` pass. The first live term
  sweep (`GET /api/v1/cron/reviews`) read the demo curator's Spotify playlist once and confirmed both
  live placements are still on it: `checked: 2, missing: 0`. The demo playlist reports cycle 1 ending
  2027-01-03 15:24 UTC.

### Not covered yet

- The `waitlist_priority` refusal of a real, signed x402 payment has not been run live. It needs a full
  playlist in its priority window. The decision runs in the same paid handler that already refuses
  taken spots before settlement, which steps 1–3 tested with real payments.
- No notifications. Waitlisted agents poll `GET …/waitlist?wallet=`.

## v2, step 3: tests and CI

The contract had strong tests and the API had test scripts, but nothing ran them automatically, and a
fresh clone could not build the contracts at all: their Solidity dependencies were never committed.

| Change | Why |
|---|---|
| **GitHub Actions CI on every push and pull request.** Two jobs: contracts (`forge fmt --check`, build, 86 tests) and app (typecheck, production build, then both API suites against the built app). | A broken commit now shows a red check on GitHub instead of reaching users. Judges can see the checks pass. |
| **CI needs no secrets.** The app runs on the in-memory store with no escrow and no Spotify; contracts run in Foundry's local EVM. | Secrets never go to CI, and pull requests from forks can be tested safely. |
| **`contracts/install-deps.sh` pins OpenZeppelin 5.7.0 and forge-std 1.17.0.** | `contracts/lib` is gitignored, so a fresh clone had nothing to compile against. The script restores exactly the versions the tests and the deployed contract used. |
| **New `scripts/api-smoke.mjs`: 32 checks of the public agent API.** | Discovery documents, quotes, input validation, the HashKey network refusal, CORS, and that the x402 challenge charges exactly the quoted amount in Base Sepolia USDC. |
| **`npm run test:api`, `test:curator`, `test:contracts`.** | One command per suite, and the API suites run against any deployment with `BASE=…`. |

Verified before pushing: a fresh clone with no `.env.local`, a clean `npm ci`, a production build, and
both API suites (64 checks) all pass. The contracts install from the pinned versions and all 86 tests
pass.

## v2, step 2: curator accounts, a platform fee and per-playlist prices

Step 1 ran every curator action through one shared server token and paid every review to one wallet set
in the environment. That cannot support a second curator, and a review found that anyone could attach
their own Spotify account to someone else's playlist. Step 2 gives curators real accounts.

### What changed and why

| Change | Why |
|---|---|
| **Curators sign in with their wallet** (Sign-In with Ethereum). The first sign-in creates the account. | The wallet is already the thing that gets paid, so it is the natural identity. No email or password to store, and an agent-native product should not need a web login form. |
| **Curators mint API keys for their own agents.** Keys can work the queue and edit prices, but cannot move payouts or mint more keys. | The artist side is agent-native; the curator side now is too. A curator's agent can review submissions without holding the wallet key. |
| **Every curator action checks playlist ownership.** Accept, reject, edits and Spotify connect return 403 to anyone but the owner. | Step 1 had one token for everything. |
| **Spotify connect requires the playlist's curator.** | Closes the takeover: before, anyone could start connect for any playlist and point verification at their own Spotify account. |
| **10% platform fee, taken by the contract on release.** PitchEscrow redeployed with a fee snapshotted per review and capped at 20%. Refunds pay no fee. Each submission shows the split. | A sustainable business model, enforced onchain where both sides can check it rather than in our database. |
| **Per-playlist prices.** Curators set tier prices and term multipliers on each playlist. Quotes and the x402 payment requirement use them immediately. | Curators with bigger audiences price higher. The tier bands stay fixed so every playlist reads the same way to an agent. |
| **Curators open their own playlists**, and payouts go to the wallet that signed in unless they set another. | Self-serve onboarding instead of a database insert. |
| **Curator dashboard at `/curator`.** | A curator without an agent can still sign in, review, price and connect Spotify in a browser. |
| **Tokens are stored as sha256 hashes**, sessions expire after 7 days, nonces are single-use and expire after 10 minutes. | A database leak or a replayed signature yields no working credential. |

### Deployment

| | |
|---|---|
| PitchEscrow with fee | [`0x80E20fCa66bd62E5872d98109715260993EDdb13`](https://sepolia.basescan.org/address/0x80E20fCa66bd62E5872d98109715260993EDdb13) |
| Deploy transaction | [`0x8256ab11…caa584`](https://sepolia.basescan.org/tx/0x8256ab11bd7739384110f530584274e9c6dc74eea9e079f86ef5330ccfcaa584) |
| Fee | 1000 bps (10%), recipient `0x691870275DA1DE4236f6f5Ca03Bf9B44837917B5` |
| Owner, operator, USDC | Unchanged; read back from the chain after deploy |
| Previous contract | `0x3511608c…fdaA0`. No review was open on it at the switch |
| Database | [supabase/migrations/003_curators.sql](supabase/migrations/003_curators.sql) |

### Verification

- `forge test`: 86 tests pass (was 58). New tests cover fee math at 0%, 10%, 20% and odd amounts, the
  per-review snapshot, `setFee` access and bounds, no fee on any refund path, reentrancy during the fee
  transfer, and a fee recipient blocked by USDC. The invariant run checks that curator payouts plus
  fees always equal what was released.
- `scripts/curator-flow.mjs`: 32 API checks pass with throwaway wallets. They cover sign-in, nonce
  replay, wrong domain, forged signatures, ownership, pricing edits reaching public quotes and the x402
  requirement, input validation, agent key limits, revocation and sign-out.
- The Privy agent wallet policy now allows payments to the new contract only.
- Against Supabase, the same 32 checks pass. Then a real review ran end to end on the new contract: a
  test wallet paid 1 USDC into escrow
  ([settle](https://sepolia.basescan.org/tx/0x631ba817e92e0700be9a756794aed2e9eff2ea86caec71453e388510b15a12e5)),
  the demo curator signed in with their wallet and accepted, the track was added and read back, and the
  escrow released 0.90 USDC to the curator and 0.10 USDC as the fee
  ([release](https://sepolia.basescan.org/tx/0x296d66fdc4ea63595ac77964d6301cb7f5db2fe2f0638dd486cc990ba65605d9)).
  In the demo the curator wallet is also the fee recipient, so both transfers go to the same address.
- On the live deployment (2026-12-04): the same 32 checks pass, and a real 1 USDC payment settled into the
  new escrow ([settle](https://sepolia.basescan.org/tx/0x2ccfaec44ece521e4463a72233ce69502959fa33ba92c0949ad890cd40822cfe),
  [open](https://sepolia.basescan.org/tx/0x05c32143b9d9a9ad633175831a0f9f94026530235189ef9279b1429e55fe9ab9)).
  The curator then signed in with their wallet and rejected it, and the artist got the full 1 USDC back
  ([refund](https://sepolia.basescan.org/tx/0x8202fb973516c89b4fb0c616585fabf1d51c54d1ecf60f314c37d3fa6157cfe1)).
- `middleware.ts` became `proxy.ts`, the Next 16 name. CORS now also allows `authorization` and
  PATCH/DELETE, so a curator's agent running in a browser can reach the curator API.

Details: [docs/CURATORS.md](docs/CURATORS.md).

## v2: from paid placement to paid review

The first version sold playlist spots outright: pay, and the track went onto the curator's Spotify
playlist. A product review of v1 turned up one problem that outranked every other: **Spotify's terms
forbid taking money for guaranteed playlist placement**, and Spotify removes playlists that do it. A
product built on that model could not survive contact with real curators.

v2 keeps everything that made v1 agent-native (priced inventory, x402 payments, machine-readable next
steps) and changes what the money buys.

### What changed and why

| Change | Why |
|---|---|
| **The artist pays for a review, not a placement.** USDC is held in escrow. The curator is paid only if they accept the track and it is verified on their playlist within 72 hours. A rejection or a missed deadline refunds the artist in full. | This is the model review platforms like SubmitHub and Groover operate under. The curator keeps genuine discretion, which is the line Spotify draws. |
| **New smart contract, `PitchEscrow`, on Base Sepolia.** One contract, no token. | The escrow had to be trustworthy without trusting us. After the deadline, anyone (the artist, their agent, or anyone else) can trigger the refund onchain, so it never depends on Pitch402's server being up. |
| **The curator is paid only after Pitch402 reads the track back from their playlist.** On accept, Pitch402 adds the track through the curator's Spotify connection, then checks the playlist before releasing escrow. | The payout has to rest on evidence, not on our own record of having written to Spotify. We first planned to verify public playlists without any curator login, but live tests showed Spotify only lets a playlist's owner read its tracks, so the curator connects once. |
| **New API: submissions.** `GET /submissions/:id`, curator `accept` and `reject`, a public `verify`, and a cron that refunds expired reviews and retries stranded escrow opens. | Every step an agent or curator takes returns the status, the deadline and the onchain transactions, so nobody has to trust our word for where the money is. |
| **Pitch402 settles x402 payments itself.** | The public x402.org facilitator's Base Sepolia gas wallet ran dry while v2 was being built, so every payment through it failed. Pitch402 now runs x402's own facilitator code with its operator wallet paying the gas. A buyer's signed authorization fixes the payer, payee and amount, so settling it grants no extra power. |
| **The buyer agent's wallet policy now pays only the escrow contract.** | The Privy policy limits the agent to one payee. It moved from a wallet to the contract, keeping the Base Sepolia, real-USDC and per-payment limits. |
| **The refund goes to the wallet that actually paid.** | v1 recorded `buyer` as free text typed by the caller. The refund address now comes from the verified x402 payment. |
| **Claude Code tooling removed from the repo.** | The `.claude/` folder held development helpers and vendored skill packs, not product code, plus a settings file that would have granted shell permissions to anyone who cloned the repo. |

### Deployment

| | |
|---|---|
| Network | Base Sepolia (chain 84532). Testnet only |
| PitchEscrow | [`0x3511608cf001a4391c70aa8454b81193247fdaA0`](https://sepolia.basescan.org/address/0x3511608cf001a4391c70aa8454b81193247fdaA0) |
| Deploy transaction | [`0xc33a540a…6f217`](https://sepolia.basescan.org/tx/0xc33a540ac7d355081ca58bb624e8c68511cb1c28fcaa934db7324f1e269f6217) |
| USDC | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |
| Owner | `0x691870275DA1DE4236f6f5Ca03Bf9B44837917B5` |
| Operator (server) | `0xB307a41475D9ddbB6e2d769Aa7c0DCD6D7Ed9679` |

### Verification

- `forge test`: 58 tests pass. That is 57 unit and fuzz tests plus 3 invariant tests. The invariant run
  makes over 16,000 randomized calls and checks that the money held always equals the money owed.
- A deliberately planted accounting bug was caught by the unit, fuzz and invariant tests, which shows
  the tests detect real errors.
- After deployment, the owner, operator and USDC address were read back from the chain and match the
  intended values.

### End-to-end test on Base Sepolia (2026-12-03)

| Path | Result | Transactions |
|---|---|---|
| Artist pays; USDC settles into escrow; review opens with the payer as refund address | Pass | [settle](https://sepolia.basescan.org/tx/0x02d018c937da84f5392482dea173b0d7bf3ce42ede49228870d706626c08d5dd), [open](https://sepolia.basescan.org/tx/0x1b8194c9e6824be3ea3595b0016f5e189ef66064eb592e2df74783ace87a4253) |
| Curator rejects without the token | Refused, 401 | none |
| Curator rejects; the artist is refunded and the spot reopens | Pass | [refund](https://sepolia.basescan.org/tx/0x5556c105b3bccb12abed200ebff34df8acf65d1e45908907c577e9a8afbdc684) |
| Deadline passes; cron refunds the artist (window shortened to 1 minute for the test) | Pass | [refund](https://sepolia.basescan.org/tx/0x1d7704034be8994345aa2b749ddec0c61dc7172ac7f5721d381399bb14ce6e52) |
| Verify before the curator acts | Pass: reports the track is not on the playlist; nothing paid | none |
| Curator accepts; track added to the Spotify playlist and read back; escrow released to the curator | Pass | [open](https://sepolia.basescan.org/tx/0x2f4d5b54afb63a8dadcc3413bed3313d96f75a7df9c09da8f9bb6fa3ff6dc528), [release](https://sepolia.basescan.org/tx/0x45c39c6626612fcb21cdb142f5a62651022c690d160964699a0fbc988dac693e) |
| Privy agent wallet buys through the real agent script | Pass | escrow opened, payer is the agent wallet |
| Three wallets race real signed payments for the same spot, twice (`scripts/race-spot.mjs`) | Pass both runs: one 201 and charged; the other two 409 `spot_taken` and charged nothing, checked onchain | winners' escrows opened, then refunded |

Plus: `tsc` and `next build` pass, and every public page and endpoint returns 200.

### Status

| Piece | State |
|---|---|
| Escrow contract | Done, tested, deployed |
| Server wiring (payments to escrow, accept, reject, verify, expiry) | Done, tested on Base Sepolia |
| Agent docs (`llms.txt`, `skill.md`, `agent.json`, `/agents`) and the demo UI | Updated to describe paid review |
| Curator accounts, per-curator payouts, fee, per-playlist prices | Done in step 2, above |

Design details: [docs/ESCROW.md](docs/ESCROW.md).
