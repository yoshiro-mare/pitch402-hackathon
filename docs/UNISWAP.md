# Uniswap in Pitch402

Written for: judges of the Uniswap prize and engineers reviewing how Pitch402 uses Uniswap.

Pitch402 sells a curator's review for one flat USDC price, held in the PitchEscrow contract on Base
Sepolia. USDC stays the only currency **inside** the escrow, so the price snapshot, the 10% fee,
refunds and complaints work exactly as before. Uniswap is used where money comes in and where it goes
out:

```
artist holds ETH ──Uniswap──▶ exact USDC ──x402──▶ PitchEscrow (USDC) ──decide──▶ curator's share ──Uniswap──▶ ETH / WETH
                                                                              └─ 10% fee stays USDC
cancel / expiry ───────────────────────────────────────────▶ USDC back to the paying wallet (unchanged)
```

| Side | What it does | Status |
|---|---|---|
| **Pay with what you hold** (artist or agent) | A quote can carry a ready Uniswap swap that turns the buyer's ETH into exactly the USDC the review is missing | Live |
| **Get paid in what you want** (curator) | The escrow swaps the curator's share into ETH or WETH when the decision is paid; any failure pays USDC instead | Live on PitchEscrow v4 [`0x2997…5997`](https://sepolia.basescan.org/address/0x299746f107AB720EF2409fD413AC349Bf9D65997) |

## Pay with what you hold

```
GET /api/v1/playlists/{id}/quote?next=1&pay_with=ETH&payer=0x<wallet>
```

`payment.funding` in the response:

| Field | Meaning |
|---|---|
| `needed` | Always `true`: choosing ETH swaps the whole price, whatever USDC the wallet holds (until 2026-12-05 it swapped only the shortfall) |
| `usdc_out_atomic` | USDC the swap delivers: the whole review price |
| `amount_in` | ETH it costs, and `max_atomic`, the most it may spend after slippage (2% by default) |
| `provider` | `uniswap_trading_api`, or `uniswap_v3_onchain` when the API could not route (see below) |
| `transaction` | `{to, data, value, chain_id}`, always to the Universal Router 2.1.2 `0x8702…2650` |

The buyer sends the transaction, waits for it, then answers the 402 exactly as before. Afterwards it
posts the swap's hash to `POST /api/v1/submissions/{id}/funding`, so the receipt can say "paid with
ETH". The server checks the outcome onchain ([lib/funding.ts](../lib/funding.ts)): ETH went into the
Universal Router, at least the price in USDC reached the payer, within 30 minutes before the payment,
and the swap funds no other review. It does not check who sent the transaction: smart accounts
(MetaMask's EIP-7702 account) have a relayer send it. Stored as `spots.funding` (migration 008). The buyer
agent does this with `npm run agent:buy -- --pay-with ETH`
([agent/buy-spot.ts](../agent/buy-spot.ts), `fundWithUniswap`).

**Why the swap does not go straight into the escrow.** x402's `exact` scheme settles a USDC
`transferWithAuthorization` signed by the payer (EIP-3009). A swap delivers USDC as a plain transfer,
which would land in the escrow unattributed: refunds, ratings and complaints all depend on knowing the
paying wallet. So the swap pays the buyer's own wallet, and the payment that follows is a normal,
signed x402 payment.

**Native ETH first.** It needs no ERC-20 approval and no Permit2 signature, so the agent sends one
transaction, and its wallet policy gains one rule ([agent/allow-uniswap.ts](../agent/allow-uniswap.ts)):
`eth_sendTransaction` only to the Universal Router, only on chain 84532, at most 0.01 ETH by default.
The server refuses to hand out a swap aimed anywhere else ([lib/uniswap.ts](../lib/uniswap.ts)), and
the agent checks again before sending, so a tampered quote fails closed in three places.

### Two routes to the same swap

1. **Uniswap Trading API** ([lib/uniswap.ts](../lib/uniswap.ts), `tradingApiFunding`):
   `POST /quote` with `type: EXACT_OUTPUT`, `swapper` and `recipient` = the payer, then the
   `swapTransaction` it returns (or `/swap`). The API key stays on the server.
2. **Built from Uniswap's onchain contracts** ([lib/uniswap-router.ts](../lib/uniswap-router.ts),
   `buildFundingSwap`), used when the API cannot route or no key is set: a QuoterV2
   `quoteExactOutputSingle` price, then a Universal Router `execute` with `WRAP_ETH`,
   `V3_SWAP_EXACT_OUT` (payer: the router's own WETH) and `UNWRAP_WETH` to return unspent ETH, through
   the v3 USDC/WETH 0.3% pool `0x4688…F4Ad`, the one Base Sepolia pool with real depth (about 21,000
   USDC and 8.2 WETH on 2026-12-05).

Why the second route exists: on 2026-12-05 every Base Sepolia quote we sent the Trading API (ETH and
WETH in, exact input and exact output, V2/V3/V4 together and separately) answered
`404 UpstreamTimeoutError`, while the same key quoted Ethereum Sepolia and Unichain Sepolia at once.
Reported in [FEEDBACK.md](../FEEDBACK.md). The response says which route was used, and why
(`fallback_reason`).

### Verified

- A wallet with 0 USDC and 0.01 ETH on a fork of Base Sepolia sent the quoted transaction
  (`provider: uniswap_v3_onchain`): it then held exactly **2.000000 USDC**, spent 0.000616 ETH on the
  swap, and got the unspent margin back. 162,389 gas.
- `pay_with=DOGE` answers `400 pay_with_unsupported`; `pay_with` without `payer` answers
  `400 payer_required`.

## Get paid in what you want

A curator picks **Get paid in** on their playlist in `/curator` (USDC, ETH or WETH), or sends
`PATCH /api/v1/curator/playlists/{id} {"payout_token": "ETH"}`. An agent key may set it: the money
still goes to the same payout wallet. It applies to every decision from then on.

When the curator decides ([lib/review.ts](../lib/review.ts), `decide` and `planPayout`), the server:

1. reads the fee rate fixed onchain when the review opened, and computes the curator's share;
2. builds a Universal Router swap of exactly that share, with `minOut` = QuoterV2's quote less 2%
   ([lib/uniswap-router.ts](../lib/uniswap-router.ts), `buildPayoutSwap`): `V3_SWAP_EXACT_IN` paid by
   the escrow through its just-in-time Permit2 allowance, then `UNWRAP_WETH` to the curator for ETH;
3. calls `decideWithSwap` with an explicit gas limit of 800k
   ([lib/escrow.ts](../lib/escrow.ts), `decideReviewWithSwap`). Estimating gas would be wrong here: the
   contract pays USDC when the swap runs out of gas, so the smallest gas that "succeeds" is the fallback;
4. reads `CuratorPaidInToken` or `PayoutSwapFailed` from the receipt and records it on the submission
   (`escrow.payout`: `token_chosen`, `status` `swapped` / `fell_back` / `usdc`, `amount_out_atomic`).

If the swap cannot even be built (QuoterV2 unreachable, say), the curator is paid in USDC with plain
`decide`, and the reason is recorded. A decision never waits on a swap.

The payout swap is built by the server, not the Trading API: the escrow contract is the swapper, and a
contract cannot sign the Permit2 permit the API's default flow asks for ([FEEDBACK.md](../FEEDBACK.md)
#2); the API was also not routing Base Sepolia at the time (#1).

PitchEscrow v4 ([contracts/src/PitchEscrow.sol](../contracts/src/PitchEscrow.sol)) adds
`decideWithSwap(id, accepted, feedbackHash, PayoutSwap{tokenOut, minOut, routerCalldata})`.

It does not trust the calldata. It checks outcomes only:

- USDC spent ≤ the curator's share (`SwapOverspent`);
- the curator's balance of `tokenOut` rose by ≥ `minOut` (`SwapOutputTooLow`);
- the escrow still holds every pending review's money (`HeldFundsTouched`);
- every approval, including Permit2's, is back to zero.

If any check fails or the router reverts, the curator is paid the full share in USDC, exactly as
`decide` would, and `PayoutSwapFailed` is emitted. A swap can never block, delay or shrink a payout.
`ReviewDecided` keeps its v3 signature, so the public curator record and the feedback-hash checks read
v4 like v3; `CuratorPaidInToken(id, curator, tokenOut, usdcIn, amountOut)` records the swap.

Verified on a fork of Base Sepolia against the deployed v4: a 2 USDC review opened, the server's
`buildPayoutSwap` built the calldata, and `decideWithSwap` paid the curator exactly the quoted
550,810,012,266,353 wei of ETH, 0.2 USDC fee to the fee recipient, escrow back to 0, events
`ReviewDecided` then `CuratorPaidInToken`. A second review with an unreachable `minOut` paid the
curator 1.8 USDC instead (`PayoutSwapFailed`).

Tests: 148 Foundry tests (unit, fuzz, and invariants with a router that misbehaves at random) and 5
fork tests against Base Sepolia, including the curator paid in native ETH through Universal Router
2.1.2 (`V3_SWAP_EXACT_IN` then `UNWRAP_WETH`). Run them with
`cd contracts && BASE_SEPOLIA_RPC_URL=https://sepolia.base.org forge test`.

## Live on production

Both directions ran on Base Sepolia through the production site on 2026-12-05, with transaction links
in the [CHANGELOG](../CHANGELOG.md#uniswap-end-to-end-on-production):

- a wallet holding only ETH swapped into exactly 2 USDC on Uniswap and paid for a review;
- the curator accepted one review and declined another, and each time was paid about 0.00055 ETH in
  the same transaction as the decision (`ReviewDecided`, then `CuratorPaidInToken`).

## Addresses (Base Sepolia, checked onchain 2026-12-05)

| Contract | Address |
|---|---|
| Universal Router 2.1.2 | `0x8702463e73f74d0b6765aBceb314Ef07aCb92650` |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` |
| v3 QuoterV2 | `0xC5290058841028F1614F3A6F0F5816cAd0df5E27` |
| v3 USDC/WETH 0.3% pool | `0x46880b404CD35c165EDdefF7421019F8dD25F4Ad` |
| WETH | `0x4200000000000000000000000000000000000006` |
| USDC | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` |

## What we chose not to build

A v4 hook. Pitch402 ships one contract with no token and no AMM; a hook would need its own pool and
liquidity seeded by us, and sees the router rather than the artist or curator. Using Uniswap's existing
liquidity at the edges serves the product; a hook would have been there for the prize.
