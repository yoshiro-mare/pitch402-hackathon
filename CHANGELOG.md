# Changelog

Written for: judges and reviewers of the Pitch402 submission.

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
