/**
 * Pitch402 configuration.
 *
 * Everything a curator can change per cycle lives here or on their playlist.
 * Prices are editable without redeploying any contract: the contract stores
 * what was actually paid, this file only decides what to quote next.
 *
 * v3 model (docs/REVIEWS.md): an artist pays for a REVIEW. The curator is paid
 * for a valid decision, accept or decline. Accepting adds the track to the
 * curator's own Spotify playlist. Nothing about the price depends on where the
 * track lands or how long it stays: that would be paying for placement.
 */

/**
 * `cycle` is the only term sold since v3. `3m` and `1y` remain in the type so
 * v2 receipts that bought them still read correctly.
 */
export type Term = 'cycle' | '3m' | '1y'

/** Terms a buyer can choose today. */
export const PURCHASABLE_TERMS: Term[] = ['cycle']

/**
 * Review slots in one cycle. A curator reviews at most this many submissions
 * per 30-day cycle; slot numbers are 1..SPOTS_PER_CYCLE. A slot number is an
 * id, not a playlist position.
 */
export const SPOTS_PER_CYCLE = 100

/** USDC has 6 decimals, not 18. */
export const USDC_DECIMALS = 6

/** Default price of one review, in whole USDC, until the curator sets their own. */
export const DEFAULT_REVIEW_PRICE = '2'

export const DEFAULT_TERM: Term = 'cycle'

/**
 * A cycle is a fixed 30 days from the moment it opens. Review slots reset each
 * cycle; buys close early when every slot is taken. See docs/CYCLES.md.
 */
export const CYCLE_DAYS = 30

/**
 * How many cycles each term covered. Only v2 placements bought 3m or 1y; they
 * keep their spot number until their term ends.
 */
export const TERM_CYCLES: Record<Term, number> = {
  cycle: 1,
  '3m': 3,
  '1y': 12,
}

/**
 * When a new cycle opens, wallets on its waitlist get this long to buy before
 * anyone else can. Joining the waitlist is free; they pay through x402 then.
 */
export const WAITLIST_PRIORITY_HOURS = 24

/** Most entries one cycle's waitlist accepts, so a free list cannot be flooded. */
export const WAITLIST_MAX = 500

/**
 * Testing only: shorten a cycle, or the waitlist's priority window, to this
 * many minutes so rollover can be exercised without waiting a month. Unset in
 * any real deployment.
 */
export const CYCLE_OVERRIDE_MINUTES = Number(process.env.PITCH402_CYCLE_MINUTES) || null
export const WAITLIST_PRIORITY_OVERRIDE_MINUTES = Number(process.env.PITCH402_WAITLIST_PRIORITY_MINUTES) || null

export function cycleLengthMs(): number {
  return CYCLE_OVERRIDE_MINUTES ? CYCLE_OVERRIDE_MINUTES * 60_000 : CYCLE_DAYS * 86_400_000
}

export function waitlistPriorityMs(): number {
  return WAITLIST_PRIORITY_OVERRIDE_MINUTES
    ? WAITLIST_PRIORITY_OVERRIDE_MINUTES * 60_000
    : WAITLIST_PRIORITY_HOURS * 3_600_000
}

/**
 * What one playlist charges: a single review price, set by the curator.
 * Changes apply to the next quote; a paid review keeps the price it was
 * bought at.
 */
export type Pricing = { reviewPrice: string }

export const DEFAULT_PRICING: Pricing = { reviewPrice: DEFAULT_REVIEW_PRICE }

/** Cap on a review price, so a typo cannot quote a fortune. */
export const MAX_REVIEW_PRICE_USDC = 10_000

/** Testnets only. Never mainnet while building. */
export type NetworkId = 'base-sepolia' | 'hsk-testnet'

export type NetworkConfig = {
  id: NetworkId
  name: string
  /** CAIP-2 identifier, e.g. eip155:84532 */
  chain: `eip155:${number}`
  chainId: number
  rpc: string
  explorer: string
  nativeCurrency: string
  /** x402 facilitator that can verify and settle here, or null if none exists */
  facilitator: string | null
  /**
   * 'live'        — a facilitator settles payments on this chain today.
   * 'unavailable' — the network is advertised, but no facilitator will settle
   *                 it yet, so a spot cannot be bought on it.
   */
  settlement: 'live' | 'unavailable'
  asset: {
    symbol: string
    /** null when no verified stablecoin address is known for this chain */
    address: string | null
    decimals: number
    /** honest flag: true only when checked against the chain itself */
    verified: boolean
    /** EIP-712 domain, read from the contract; null when the asset is unknown */
    eip712: { name: string; version: string } | null
    note?: string
  }
}

export const DEFAULT_NETWORK: NetworkId = 'base-sepolia'

export const NETWORKS: Record<NetworkId, NetworkConfig> = {
  'base-sepolia': {
    id: 'base-sepolia',
    name: 'Base Sepolia',
    chain: 'eip155:84532',
    chainId: 84532,
    rpc: 'https://sepolia.base.org',
    explorer: 'https://sepolia.basescan.org',
    nativeCurrency: 'ETH',
    facilitator: 'https://x402.org/facilitator',
    settlement: 'live',
    asset: {
      symbol: 'USDC',
      /**
       * Verified 2026-09-19 against chain 84532 by eth_call: symbol() "USDC",
       * name() "USDC", decimals() 6, EIP-712 version() "2", contract has code.
       * Matches the address shipped in @x402/evm.
       */
      address: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
      decimals: USDC_DECIMALS,
      verified: true,
      eip712: { name: 'USDC', version: '2' },
    },
  },
  'hsk-testnet': {
    id: 'hsk-testnet',
    name: 'HashKey Chain Testnet',
    chain: 'eip155:133',
    chainId: 133,
    rpc: 'https://testnet.hsk.xyz',
    explorer: 'https://testnet-explorer.hsk.xyz',
    nativeCurrency: 'HSK',
    /**
     * No facilitator is confirmed for this chain. x402.org/facilitator lists
     * eip155:84532 and Solana only — checked 2026-09-20 — so we advertise the
     * network but never claim it will settle there.
     */
    facilitator: null,
    settlement: 'unavailable',
    asset: {
      symbol: 'USDC',
      /**
       * No testnet stablecoin address verified. Chain id 133 and the RPC were
       * confirmed live (eth_chainId returned 0x85), but the explorer API was
       * unreachable and no testnet USDC address could be checked onchain.
       * Deliberately left null rather than guessed: a wrong token address
       * loses funds. Mainnet USDC.e is NOT used here — testnets only.
       */
      address: null,
      decimals: USDC_DECIMALS,
      verified: false,
      eip712: null,
      note: 'Asset TBD. No verified testnet stablecoin address on chain 133 yet, so spots cannot be bought on this network.',
    },
  },
}

/** Base Sepolia stays the default rail. */
export const PAYMENT = NETWORKS[DEFAULT_NETWORK]

/**
 * Where buyers pay. Set PITCH402_PAY_TO in .env.local — never hardcode an
 * address here and never commit a key. The same EVM address works on both
 * testnets for the demo. null means payments are unconfigured.
 */
export const PAY_TO = process.env.PITCH402_PAY_TO ?? null

/**
 * The PitchEscrow contract on Base Sepolia. When set, buyers pay the contract
 * instead of PAY_TO: the money is held until the curator makes a valid
 * decision, or refunded in full. See docs/REVIEWS.md.
 */
export const ESCROW_ADDRESS = process.env.PITCH402_ESCROW_ADDRESS?.trim() || null

/**
 * Fallback only. The API reads the fee from the PitchEscrow contract
 * (lib/fees.ts): feeBps() for new reviews, getReview(id).feeBps for opened
 * ones. This value (basis points, 1000 = 10%) is used, and labeled
 * fee_source "config", only when the chain cannot be read. Refunds never pay a fee.
 */
export const PLATFORM_FEE_BPS = Number(process.env.PITCH402_PLATFORM_FEE_BPS ?? 1000)

/** How long a curator has to decide before the artist is refunded in full. */
export const REVIEW_WINDOW_HOURS = 72

/**
 * What makes a decision valid, and therefore paid (docs/REVIEWS.md). A curator
 * who cannot meet these cancels instead, which refunds the artist in full.
 */
export const FEEDBACK_RULES = {
  /** declining needs real reasons: at least this many words */
  declineMinWords: 20,
  /** accepting needs a short note to the artist */
  acceptMinWords: 3,
  maxChars: 2000,
  /** fit rating, 1 (not a fit) to 5 (perfect fit); required to decline */
  fitMin: 1,
  fitMax: 5,
} as const

/**
 * Quality guards on a decision (docs/REVIEWS.md "Bad reviews").
 *
 * Copy-paste: a decision whose text is a near-duplicate of feedback the same
 * curator already gave is refused before any money moves. Similarity is the
 * Jaccard index of word 3-grams; only texts of at least `minWords` words are
 * compared, so short accept notes like "Love it, added" are never blocked.
 *
 * Complaints: the paying wallet can report a decided review within
 * `windowDays`. The operator rules; an upheld complaint is refunded from
 * Pitch402's fee revenue and counts against the curator. `suspendAt` upheld
 * complaints within `suspendWindowDays` stop the curator's playlists selling.
 */
export const DUPLICATE_FEEDBACK = {
  threshold: 0.8,
  minWords: 20,
  shingle: 3,
} as const

export const COMPLAINTS = {
  windowDays: 7,
  detailsMaxChars: 500,
  suspendAt: 3,
  suspendWindowDays: 90,
} as const

/**
 * After a track is accepted and added, the daily check watches it this long,
 * so the public record can say whether curators keep what they accept.
 * The curator decides how long a track stays; nobody pays for it.
 */
export const KEEP_WATCH_DAYS = 30

/** The "kept" signal: still on the playlist this many days after it was added. */
export const KEPT_AFTER_DAYS = 7

/**
 * Curator vetting. A playlist with fewer Spotify followers than this is served
 * as `meets_minimum: false` so agents can filter it out. It is a label, not a
 * block: a new curator can still sell reviews, and the buyer sees the number.
 */
export const MIN_CURATOR_FOLLOWERS = Number(process.env.PITCH402_MIN_FOLLOWERS ?? 100)

/**
 * How a playlist treats AI-made music, and how a submission declares it.
 *   open           any track, disclosed or not
 *   disclosed      any track, but the submission must state its AI use
 *   no_generated   no fully AI-generated tracks (assisted is fine); must state
 *   no_ai          human-made only; must state
 */
export type AiPolicy = 'open' | 'disclosed' | 'no_generated' | 'no_ai'
export const AI_POLICIES: AiPolicy[] = ['open', 'disclosed', 'no_generated', 'no_ai']
export type AiUsage = 'none' | 'assisted' | 'generated' | 'not_stated'
export const AI_USAGES: AiUsage[] = ['none', 'assisted', 'generated']

/** Genres a curator can tag a playlist with: free text, normalized, at most this many. */
export const MAX_GENRES = 5

/**
 * Testing only: shorten the review window to this many minutes so the refund
 * path can be exercised without waiting three days. Unset in any real deployment.
 */
export const REVIEW_WINDOW_OVERRIDE_MINUTES = Number(process.env.PITCH402_REVIEW_WINDOW_MINUTES) || null

/**
 * Trust signals (docs/TRUST.md). Rates and medians are shown only once a
 * curator has this many decided reviews; before that they are a "New curator"
 * and only raw counts are served, so 1 of 1 never reads as "100%".
 */
export const TRUST_MIN_DECIDED = 10

/** Same rule for the artists' rating of feedback, and for the "kept" share. */
export const TRUST_MIN_RATED = 5
export const TRUST_MIN_KEPT_SAMPLE = 5

/**
 * PitchEscrow v3 (pay for a decision), deployed to Base Sepolia on 2026-12-05.
 * Pay-for-decision reviews start here; v4 keeps the same rules.
 */
export const ESCROW_V3_ADDRESS = '0x36fC2842515CC3C57c4BcAd3F643bd48D1F1596b'
export const ESCROW_V3_FROM = '2026-12-05'

/**
 * PitchEscrow v4: v3 plus `decideWithSwap`, which pays the curator's share in
 * the token they chose through Uniswap and falls back to USDC on any failure
 * (docs/UNISWAP.md). Deployed 2026-12-05 in tx
 * 0xd6463f81ca46baebebd481321982eabc30d539e3cb9b44f3f9af5840006bfa09.
 * PITCH402_ESCROW_ADDRESS must equal this, or buys answer 503 escrow_not_current
 * (lib/escrow.ts escrowVersionMismatch) rather than open reviews on a contract
 * this server no longer decides on. See docs/ESCROW.md.
 */
export const ESCROW_V4_ADDRESS = '0x299746f107AB720EF2409fD413AC349Bf9D65997'
export const ESCROW_V4_FROM = '2026-12-05'

/**
 * Every PitchEscrow deployment that has held reviews, newest first, so anyone
 * can recompute a curator's record from onchain events.
 */
export const ESCROW_DEPLOYMENTS = [
  {
    address: ESCROW_V4_ADDRESS,
    version: 4,
    fee_bps: 1000,
    from: ESCROW_V4_FROM,
    note: 'current. v3 rules, plus the curator may be paid in ETH or WETH through Uniswap (CuratorPaidInToken), with USDC on any failure (PayoutSwapFailed)',
    paid_event: 'ReviewDecided(bytes32 indexed id, address indexed curator, bool indexed accepted, bytes32 feedbackHash, uint96 curatorAmount, uint96 fee)',
    refunded_event: 'ReviewRefunded(bytes32 indexed id, address indexed artist, uint96 amount, uint8 reason)  // 0 cancelled, 1 expired',
  },
  {
    address: ESCROW_V3_ADDRESS,
    version: 3,
    fee_bps: 1000,
    from: ESCROW_V3_FROM,
    until: ESCROW_V4_FROM,
    note: 'v3, retired. The curator is paid for a valid decision, accept or decline, in USDC; every review on it is closed',
    paid_event: 'ReviewDecided(bytes32 indexed id, address indexed curator, bool indexed accepted, bytes32 feedbackHash, uint96 curatorAmount, uint96 fee)',
    refunded_event: 'ReviewRefunded(bytes32 indexed id, address indexed artist, uint96 amount, uint8 reason)  // 0 cancelled, 1 expired',
  },
  {
    address: '0x80E20fCa66bd62E5872d98109715260993EDdb13',
    version: 2,
    fee_bps: 1000,
    from: '2026-12-04',
    until: ESCROW_V3_FROM,
    note: 'v2, retired. Paid the curator only for a verified placement; every review on it is closed',
    paid_event: 'ReviewReleased(bytes32 indexed id, address indexed curator, uint96 curatorAmount, uint96 fee)',
    refunded_event: 'ReviewRefunded(bytes32 indexed id, address indexed artist, uint96 amount, uint8 reason)  // 0 rejected, 1 expired',
  },
  {
    address: '0x3511608cf001a4391c70aa8454b81193247fdaA0',
    version: 1,
    fee_bps: 0,
    from: '2026-12-03',
    until: '2026-12-04',
    note: 'v1, no fee, retired; every review on it is closed',
    // v1 had no fee, so its release event carries one amount.
    paid_event: 'ReviewReleased(bytes32 indexed id, address indexed curator, uint96 amount)',
    refunded_event: 'ReviewRefunded(bytes32 indexed id, address indexed artist, uint96 amount, uint8 reason)  // 0 rejected, 1 expired',
  },
] as const

/**
 * Uniswap, used at the edges of the escrow only (docs/UNISWAP.md). Inside
 * PitchEscrow everything stays USDC: the price snapshot, the fee, refunds.
 *   - pay with what you hold: a quote can carry a ready Uniswap swap that turns
 *     the buyer's ETH into the exact USDC the review costs (Trading API, EXACT_OUTPUT);
 *   - get paid in what you want: escrow v4 swaps the curator's share at decide.
 *
 * Addresses verified 2026-12-05 against Base Sepolia (code present) and the
 * Uniswap deployments pages. Testnet only.
 */
export const UNISWAP = {
  tradingApi: process.env.UNISWAP_API_URL?.trim() || 'https://trade-api.gateway.uniswap.org/v1',
  /** Universal Router 2.1.2. The Trading API rejects 2.0 and 2.1.1 since 2026-10-21. */
  universalRouterVersion: '2.1.2',
  universalRouter: '0x8702463e73f74d0b6765aBceb314Ef07aCb92650',
  permit2: '0x000000000022D473030F116dDEE9F6B43aC78BA3',
  /** Default slippage for funding swaps, percent. Testnet pools are thin. */
  slippagePercent: Number(process.env.UNISWAP_SLIPPAGE_PERCENT ?? 2),
} as const

/** Native ETH, as the Trading API writes it. */
export const NATIVE_TOKEN = '0x0000000000000000000000000000000000000000'

/**
 * Tokens a buyer may hold instead of USDC. Native ETH only for now: it needs no
 * approval and no Permit2 signature, so the agent sends one transaction and the
 * agent wallet's spend policy stays a single rule.
 */
export const PAY_WITH_TOKENS = {
  ETH: { symbol: 'ETH', address: NATIVE_TOKEN, decimals: 18 },
} as const
export type PayWithSymbol = keyof typeof PAY_WITH_TOKENS

/**
 * What a curator can be paid in, per playlist. USDC is paid by `decide`; the
 * others by `decideWithSwap` through Uniswap, which pays USDC instead if the
 * swap cannot meet its minimum. The platform fee is always USDC.
 */
export const PAYOUT_TOKENS = ['USDC', 'ETH', 'WETH'] as const
export type PayoutToken = (typeof PAYOUT_TOKENS)[number]
export function isPayoutToken(value: unknown): value is PayoutToken {
  return typeof value === 'string' && (PAYOUT_TOKENS as readonly string[]).includes(value)
}

/** Where a review pays out when the playlist has no wallet of its own. */
export const DEFAULT_CURATOR_WALLET = process.env.PITCH402_CURATOR_WALLET?.trim() || null

export function isNetworkId(value: string): value is NetworkId {
  return value === 'base-sepolia' || value === 'hsk-testnet'
}

export function networkFor(id: NetworkId): NetworkConfig {
  return NETWORKS[id]
}

/** Networks a client may choose, in advertised order (default first). */
export function networkList(): NetworkConfig[] {
  return [NETWORKS[DEFAULT_NETWORK], ...Object.values(NETWORKS).filter((n) => n.id !== DEFAULT_NETWORK)]
}

export function isValidTerm(value: string): value is Term {
  return value === 'cycle' || value === '3m' || value === '1y'
}

export function isPurchasableTerm(value: string): value is Term {
  return (PURCHASABLE_TERMS as string[]).includes(value)
}
