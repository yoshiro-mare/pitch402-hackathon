# Feedback for Uniswap

Written for: the Uniswap developer team, as part of the Build with Uniswap prize.

Pitch402 uses the Uniswap Trading API and Uniswap's onchain contracts on **Base Sepolia (84532)** so
an AI agent holding ETH can pay for a USDC-priced service over x402, and so a service provider can be
paid in the token they choose. How we use it: [docs/UNISWAP.md](docs/UNISWAP.md). Everything below
happened while building it, between 2026-12-05 and the submission.

## What blocked us

### 1. Trading API: every Base Sepolia quote failed with `UpstreamTimeoutError`

The supported-chains page lists 84532 as a testnet "accessible via the API". On 2026-12-05, with a
fresh key from the developer dashboard:

- Every `POST /v1/quote` on 84532 answered `404 {"errorCode":"UpstreamTimeoutError","detail":"A routing
  dependency timed out or failed; the request may succeed on retry."}`. We tried ETH→USDC and
  WETH→USDC, `EXACT_INPUT` and `EXACT_OUTPUT`, `protocols` of `["V3"]`, `["V4"]` and
  `["V2","V3","V4"]`, a plain EOA swapper, and five retries six seconds apart. Example requestId:
  `51bb1bc9e714b6c4880d710becd2d3bf`.
- The same key, in the same minute, quoted ETH→USDC on Ethereum Sepolia (11155111) and Unichain Sepolia
  (1301) with `routing: CLASSIC`.
- `POST /v1/check_approval` on 84532 worked.
- Onchain, the Base Sepolia v3 USDC/WETH 0.3% pool `0x4688…F4Ad` has about 21,000 USDC and quotes fine
  through QuoterV2, so liquidity is not the problem.

What would have helped: a status page per chain, or an error that says the chain's router is down
rather than "may succeed on retry". "Retry" sent us into a loop before we tried another chain. We now
fall back to building the swap ourselves from QuoterV2 and Universal Router, and tell the caller which
route was used.

### 2. Paying a contract swapper through the Trading API

Our escrow contract is the swapper when it pays a curator in ETH. A contract cannot produce the
`permitData` signature the default flow asks for. The OpenAPI spec mentions `x-permit2-disabled`, but
says it routes through a "Proxy Universal Router", which is not on the Base Sepolia deployments page,
and our contract only approves one router. A short "contract as swapper" section in the integration
guide would help: which header, which router, and whether an existing Permit2 allowance (set just in
time in the same transaction) is enough to get calldata without `PERMIT2_PERMIT`.

## What was confusing

### 3. Two V4Quoter addresses answer on Base Sepolia

The v4 deployments page lists V4Quoter `0x5e6B8B8AFA7e5CEF6C09dd2A67aBA9FB12C75623`. An older address,
`0x4a6513c898fe1b2d0e78d3b0e0a4a151589b1cba`, still has code and returns plausible quotes, and it is
the one some tutorials and older answers show. Marking superseded addresses as such on the deployments
page would prevent quiet use of the old one.

### 4. Universal Router 2.1.x parameter change was easy to miss

`V3_SWAP_EXACT_IN/OUT` gained a trailing `uint256[] minHopPriceX36` in 2.1.1. The commands concept
page does not show it, and the repository has no 2.1.2 tag, so we confirmed the encoding from the 2.1.1
source and then by a fork test against the deployed 2.1.2 bytecode. Calldata built from older examples
reverts with no useful message.

### 5. Testnet v4 pools disagree with each other on price

On 2026-12-05 the v4 native ETH/USDC 0.05% pool priced ETH at about 4,215 USDC, while the v3 USDC/WETH
pools sat around 3,000–3,850 and the deep one at about 3,258. The v4 pools hold roughly $15–20 of depth
each. That's expected on a testnet, but a note on which testnet pools are maintained would save
integrators from picking a stale one.

## What worked well

- The Markdown version of every docs page (`/docs/<path>.md`) and the published `llms.txt` made it
  quick for an agent to read the docs accurately.
- The OpenAPI spec at `/v1/api.json` is complete enough to build against without guessing. In
  particular, `isTokenApprovalApplicable` and the `swapTransaction` returned directly with a CLASSIC
  quote save a round trip.
- The `x-agent-info` header is a good idea; we send it.
- Universal Router's command model made "wrap, swap exact out, return unspent ETH" a single
  transaction, and the same router serves our contract's payouts.

## Suggestions

- The `pay-with-any-token` skill in `uniswap-ai` covers x402 on Tempo with mainnet sources. A testnet
  path (Base Sepolia, where most x402 demos run) would let hackathon teams use it as is. Our flow is
  one way to do it: quote `EXACT_OUTPUT` into the payer's own wallet, then sign EIP-3009 as usual.
