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
| **Get paid in what you want** (curator) | The escrow swaps the curator's share into ETH or WETH when the decision is paid; any failure pays USDC instead | Contract built and tested; deploying |

## Pay with what you hold

```
GET /api/v1/playlists/{id}/quote?next=1&pay_with=ETH&payer=0x<wallet>
```

`payment.funding` in the response:

| Field | Meaning |
|---|---|
| `needed` | `false` if the wallet already holds enough USDC. Then there is nothing to swap |
| `usdc_out_atomic` | USDC the swap delivers: the price minus the wallet's current balance |
| `amount_in` | ETH it costs, and `max_atomic`, the most it may spend after slippage (2% by default) |
| `provider` | `uniswap_trading_api`, or `uniswap_v3_onchain` when the API could not route (see below) |
| `transaction` | `{to, data, value, chain_id}`, always to the Universal Router 2.1.2 `0x8702…2650` |

The buyer sends the transaction, waits for it, then answers the 402 exactly as before. The buyer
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
  `400 payer_required`; a wallet that already holds the price gets `needed: false`.

## Get paid in what you want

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

Tests: 148 Foundry tests (unit, fuzz, and invariants with a router that misbehaves at random) and 5
fork tests against Base Sepolia, including the curator paid in native ETH through Universal Router
2.1.2 (`V3_SWAP_EXACT_IN` then `UNWRAP_WETH`). Run them with
`cd contracts && BASE_SEPOLIA_RPC_URL=https://sepolia.base.org forge test`.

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
