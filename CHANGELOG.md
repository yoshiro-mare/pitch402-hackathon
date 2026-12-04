# Changelog

Written for: judges and reviewers of the Pitch402 submission.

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
| Curator accounts and per-curator payouts | Planned, step 2 |

Design details: [docs/ESCROW.md](docs/ESCROW.md).
