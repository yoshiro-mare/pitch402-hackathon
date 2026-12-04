# Changelog

Written for: judges and reviewers of the Pitch402 submission.

## v2: from paid placement to paid review (in progress)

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
| **The curator adds the track by hand; Pitch402 verifies the public playlist.** | Spotify now limits apps in development mode to a few manually approved users, and full API access requires a registered company and about 250k monthly users. Verifying a public playlist needs no curator login, so any curator can join. |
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

### Status

| Piece | State |
|---|---|
| Escrow contract | Done, tested, deployed |
| Server wiring (payments to escrow, accept, reject, verify, expiry) | Next |
| Curator accounts and per-curator payouts | Planned, step 2 |

Design details: [docs/ESCROW.md](docs/ESCROW.md).
