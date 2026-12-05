/**
 * Pitch402 configuration.
 *
 * Everything a curator can change per cycle lives here. Tiers and term
 * multipliers are editable without redeploying any contract: the contract
 * stores what was actually paid, this file only decides what to quote next.
 */

export type Term = 'cycle' | '3m' | '1y'

/**
 * Tiers are what a person picks from. Spot numbers stay the unit of inventory —
 * a receipt and the API still talk in numbers — but a buyer chooses a price
 * band and gets the first free spot inside it.
 */
export type TierId = 'top' | 'front' | 'mid' | 'shelf'

export type Tier = {
  /** stable id a client selects by: ?tier=mid */
  id: TierId
  /** human label for the band */
  label: string
  /** first spot number in this tier, inclusive */
  from: number
  /** last spot number in this tier, inclusive */
  to: number
  /** base price in whole USDC, as a decimal string */
  price: string
}

/** Spots in one cycle. Spot numbers are 1..SPOTS_PER_CYCLE. */
export const SPOTS_PER_CYCLE = 100

/** USDC has 6 decimals, not 18. */
export const USDC_DECIMALS = 6

/** Default tier ladder. Editable per cycle. */
export const TIERS: Tier[] = [
  { id: 'top', label: 'Top', from: 1, to: 1, price: '10' },
  { id: 'front', label: 'Front', from: 2, to: 3, price: '5' },
  { id: 'mid', label: 'Mid', from: 4, to: 10, price: '3' },
  { id: 'shelf', label: 'Shelf', from: 11, to: 100, price: '1' },
]

export function isTierId(value: string): value is TierId {
  return TIERS.some((t) => t.id === value)
}

export function tierById(id: TierId): Tier {
  const tier = TIERS.find((t) => t.id === id)
  if (!tier) throw new Error(`no tier configured with id ${id}`)
  return tier
}

/** Term multipliers. Editable per cycle. */
export const TERM_MULTIPLIERS: Record<Term, number> = {
  cycle: 1,
  '3m': 3,
  '1y': 10,
}

export const DEFAULT_TERM: Term = 'cycle'

/**
 * A cycle is a fixed 30 days from the moment it opens. Buys close early when
 * every spot is taken, but placements run to the cycle's end date either way.
 * See docs/CYCLES.md.
 */
export const CYCLE_DAYS = 30

/**
 * How many cycles each term covers. The price multipliers (1x, 3x, 10x) are
 * what a curator charges; this is what the artist gets for it. A 3m or 1y
 * placement keeps its spot number as it rolls into the following cycles.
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
 * What one playlist charges. Curators edit the price of each tier and the term
 * multipliers; the tier bands (which spots each covers) are fixed so every
 * playlist reads the same way to an agent. Changes apply to the next quote;
 * a paid spot keeps the price it was bought at.
 */
export type Pricing = { tiers: Tier[]; termMultipliers: Record<Term, number> }

export const DEFAULT_PRICING: Pricing = { tiers: TIERS, termMultipliers: TERM_MULTIPLIERS }

/** Cap on a single tier price, so a typo cannot quote a fortune. */
export const MAX_TIER_PRICE_USDC = 10_000

/** Cap on a term multiplier. */
export const MAX_TERM_MULTIPLIER = 100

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
 * instead of PAY_TO: the money is held until the curator accepts and the track
 * is verified on their playlist, or refunded. See docs/ESCROW.md.
 */
export const ESCROW_ADDRESS = process.env.PITCH402_ESCROW_ADDRESS?.trim() || null

/**
 * Fallback only. The API reads the fee from the PitchEscrow contract
 * (lib/fees.ts): feeBps() for new reviews, getReview(id).feeBps for opened
 * ones. This value (basis points, 1000 = 10%) is used, and labeled
 * fee_source "config", only when the chain cannot be read. Refunds never pay a fee.
 */
export const PLATFORM_FEE_BPS = Number(process.env.PITCH402_PLATFORM_FEE_BPS ?? 1000)

/** How long a curator has to accept and get the track verified before the artist is refunded. */
export const REVIEW_WINDOW_HOURS = 72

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

/**
 * Every PitchEscrow deployment that has held reviews, newest first, so anyone
 * can recompute a curator's record from onchain events.
 */
export const ESCROW_DEPLOYMENTS = [
  {
    address: '0x80E20fCa66bd62E5872d98109715260993EDdb13',
    fee_bps: 1000,
    from: '2026-12-04',
    note: 'current, 10% platform fee',
    released_event: 'ReviewReleased(bytes32 indexed id, address indexed curator, uint96 curatorAmount, uint96 fee)',
  },
  {
    address: '0x3511608cf001a4391c70aa8454b81193247fdaA0',
    fee_bps: 0,
    from: '2026-12-03',
    until: '2026-12-04',
    note: 'v1, no fee, retired; every review on it is closed',
    // v1 had no fee, so its release event carries one amount.
    released_event: 'ReviewReleased(bytes32 indexed id, address indexed curator, uint96 amount)',
  },
] as const

/**
 * Where an accepted review pays out when the playlist has no wallet of its own.
 * Per-curator wallets arrive with curator accounts (step 2).
 */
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

export function tierFor(spot: number): Tier {
  const tier = TIERS.find((t) => spot >= t.from && spot <= t.to)
  if (!tier) throw new Error(`no tier configured for spot ${spot}`)
  return tier
}
