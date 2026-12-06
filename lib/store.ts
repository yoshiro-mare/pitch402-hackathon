import { randomUUID } from 'node:crypto'
import {
  DEFAULT_PRICING,
  KEEP_WATCH_DAYS,
  SPOTS_PER_CYCLE,
  USDC_DECIMALS,
  WAITLIST_MAX,
  cycleLengthMs,
  type AiPolicy,
  type AiUsage,
  type NetworkId,
  type Pricing,
  type Term,
  isPayoutToken,
  type PayoutToken,
} from '@/config/pitch402.config'
import { db, dbEnabled, isUniqueViolation } from '@/lib/db'

/**
 * Inventory and receipts.
 *
 * Two backends behind one API. With Supabase configured, everything lives in
 * Postgres and survives restarts and multiple server instances. Without it,
 * everything lives in memory so the project runs with no setup — which is the
 * right default for local development, and unsafe for anything else.
 *
 * Reads that only look at an already-loaded playlist stay synchronous; anything
 * that touches storage is async.
 */

/**
 * What happened when we tried to put this track on the curator's Spotify
 * playlist. Recorded per sale, never assumed: a spot can be paid for and the
 * Spotify write can still fail, and the receipt has to say so.
 */
export type Placement = {
  /**
   * 'placed'  — the track is on the playlist at `position`
   * 'failed'  — Spotify refused; `error` says why, and the sale can be retried
   * 'skipped' — no curator playlist is connected, so there was nothing to write to
   * 'removed' — the paid term ended and Pitch402 took the track back off
   */
  status: 'placed' | 'failed' | 'skipped' | 'removed'
  /** zero-based index we asked Spotify to insert at, or null when nothing was written */
  position: number | null
  /** Spotify's snapshot id for the version of the playlist we created */
  snapshotId: string | null
  placedAt: string | null
  error: string | null
  reason: string | null
}

/**
 * Where a paid review stands. See docs/REVIEWS.md.
 *
 * v3, pay for a decision:
 *   pending_review — paid and escrowed, the curator has not decided
 *   accepted       — the curator said yes with a note and was paid; the track is added to their playlist
 *   declined       — the curator said no with written feedback and a fit rating, and was paid
 *   cancelled      — refunded in full before any decision (the curator passed, or the review could not be done)
 *   expired        — no decision before the deadline; refunded in full
 *
 * History, kept so old receipts and the public record still read correctly:
 *   placed         — v2: verified on the playlist, escrow released to the curator
 *   rejected       — v2: the curator said no and the artist was refunded (curators were not paid to decline)
 *   completed      — v2: placed, and its paid term has ended
 *   legacy         — v1: paid placement, no escrow
 */
export type SubmissionStatus =
  | 'pending_review'
  | 'accepted'
  | 'declined'
  | 'cancelled'
  | 'expired'
  | 'placed'
  | 'rejected'
  | 'completed'
  | 'legacy'

export const SUBMISSION_STATUSES: SubmissionStatus[] = [
  'pending_review',
  'accepted',
  'declined',
  'cancelled',
  'expired',
  'placed',
  'rejected',
  'completed',
  'legacy',
]

/**
 * Statuses that hold a review slot in their cycle. A decided review used the
 * curator's time, so it keeps its slot; a refunded one gives it back.
 */
export const ACTIVE_STATUSES: SubmissionStatus[] = ['pending_review', 'accepted', 'declined', 'placed', 'legacy']

/**
 * A curator's decision as recorded. `hash` is what went onchain in
 * PitchEscrow.decide; feedbackPreimage() rebuilds the exact bytes it hashes.
 */
export type Feedback = {
  accepted: boolean
  text: string
  /** 1 (not a fit) to 5 (perfect fit); required to decline, optional to accept */
  fitRating: number | null
  hash: string
}

export type ComplaintReason = 'copy_paste' | 'did_not_listen' | 'off_topic' | 'abusive'
export type ComplaintStatus = 'open' | 'upheld' | 'dismissed'

/**
 * The paying wallet's signed report that a review was not done properly. See
 * docs/REVIEWS.md "Complaints". Disagreeing with a decision is not a reason.
 * The operator rules on it; an upheld complaint is refunded from Pitch402's
 * fee revenue (refundTx) and counts against the curator.
 */
export type Complaint = {
  reason: ComplaintReason
  details: string | null
  filedAt: string
  signature: string
  status: ComplaintStatus
  resolvedAt: string | null
  resolutionNote: string | null
  refundTx: string | null
}

/**
 * How the curator was paid for a decision. `usdc`: plain `decide`. `swapped`:
 * escrow v4 `decideWithSwap` delivered `token` through Uniswap
 * (CuratorPaidInToken). `fell_back`: the swap was attempted and the curator was
 * paid the full share in USDC instead (PayoutSwapFailed), or no swap could be
 * built. `token` is what the curator asked for, so a fallback still shows it.
 * Amounts are atomic strings; `amountOut` is in the token's own units.
 */
export type Payout = {
  token: 'USDC' | 'ETH' | 'WETH'
  status: 'usdc' | 'swapped' | 'fell_back'
  usdcIn: string | null
  amountOut: string | null
  minOut: string | null
  reason: string | null
}

/**
 * How the artist funded the payment, when they paid with ETH: a Uniswap swap
 * from the paying wallet into the review price in USDC, checked onchain before
 * it is recorded (lib/funding.ts). Amounts are atomic strings: `amountIn` in
 * wei, `usdcOut` in USDC units.
 */
export type Funding = {
  token: 'ETH'
  tx: string
  amountIn: string
  usdcOut: string
  swappedAt: string
}

export function isActive(status: SubmissionStatus): boolean {
  return ACTIVE_STATUSES.includes(status)
}

export type SoldSpot = {
  status: SubmissionStatus
  /** wallet that paid, from the verified x402 payment. Refunds go here. */
  payer: string | null
  /** wallet the escrow pays when the review succeeds */
  curatorWallet: string | null
  /** when the escrow refunds the artist if no placement is verified, ISO */
  deadline: string | null
  escrowOpenTx: string | null
  /** release (curator paid) or refund (artist paid back) transaction */
  escrowCloseTx: string | null
  decidedAt: string | null
  statusReason: string | null
  /** the cycle the spot was bought in */
  cycle: number
  /**
   * The cycle this submission holds its spot in. Equal to `cycle` until a 3m
   * or 1y placement (or a review still in progress) rolls into the next cycle,
   * keeping its spot number. One holder per (playlist, holdsCycle, spot).
   */
  holdsCycle: number
  /** last cycle the paid term covers, set when the placement is verified */
  lastCycle: number | null
  /** when the daily term check last read the curator's playlist */
  termCheckedAt: string | null
  /** what that check found: is the track still on the playlist? */
  termPresent: boolean | null
  /**
   * First time a term check found the track missing before its term ended.
   * Never cleared, even if the track comes back: it is a public record.
   */
  removedEarlyAt: string | null
  spot: number
  /** price snapshotted at payment, in USDC's smallest unit */
  amountAtomic: string
  amount: string
  term: Term
  trackUri: string
  buyer: string | null
  /** which chain the buyer chose to pay on */
  network: NetworkId
  addedAt: string
  receiptId: string
  placement: Placement
  /** the curator's decision, once made (v3) */
  feedback: Feedback | null
  /** the paying artist's rating of that feedback, 1 (useless) to 5 (very useful), signed by the payer */
  artistRating: number | null
  artistRatedAt: string | null
  /** how the artist says AI was used in the track */
  aiUsage: AiUsage
  /** the payer's complaint about the review, if they filed one */
  complaint: Complaint | null
  /** how the curator was paid for the decision; null until decided */
  payout: Payout | null
  /** the artist's Uniswap swap into USDC, when they paid with ETH */
  funding: Funding | null
}

export type Receipt = SoldSpot & {
  id: string
  playlistId: string
  currency: 'USDC'
  decimals: number
  /** how the payment was settled */
  paymentMethod: 'x402'
  paymentReference: string | null
  /** true once the facilitator confirms settlement */
  settled: boolean
}

export type Playlist = {
  id: string
  name: string
  curator: string
  /** Spotify playlist this cycle writes to. Curator-owned, never editorial. */
  spotifyPlaylistId: string | null
  spotifyPlaylistName: string | null
  spotifyPlaylistUrl: string | null
  spotifyOwnerId: string | null
  spotifyFollowers: number | null
  /**
   * How many items the playlist already held when the curator connected it.
   * Spot ordering is kept relative to those, so attaching a playlist that is
   * not empty does not scramble it.
   */
  spotifyBaseOffset: number
  spotifyConnectedAt: string | null
  cycle: number
  /** when the current cycle opened. It ends cycleLengthMs() later. */
  cycleStartedAt: string
  status: 'open' | 'full' | 'closed'
  spotsPerCycle: number
  /** where accepted reviews pay out; falls back to PITCH402_CURATOR_WALLET */
  curatorWallet: string | null
  /** the curator account that owns this playlist, or null for an unclaimed one */
  curatorId: string | null
  /** this playlist's review price; DEFAULT_PRICING until the curator sets it */
  pricing: Pricing
  /** genre tags, lowercase, at most MAX_GENRES */
  genres: string[]
  /** how this playlist treats AI-made music */
  aiPolicy: AiPolicy
  /** what the curator is paid in: USDC, or ETH / WETH through Uniswap (escrow v4) */
  payoutToken: PayoutToken
  /** every submission this cycle, active or not. Use activeSold() for inventory. */
  sold: SoldSpot[]
}

export class SpotTakenError extends Error {
  constructor(public readonly spot: number) {
    super(`spot ${spot} is already taken`)
    this.name = 'SpotTakenError'
  }
}

export type SellInput = {
  spot: number
  /** price snapshotted at purchase, in USDC's smallest unit */
  amountAtomic: string
  amount: string
  term: Term
  trackUri: string
  buyer: string | null
  network: NetworkId
  paymentMethod: 'x402'
  paymentReference: string | null
  payer: string | null
  curatorWallet: string | null
  deadline: string | null
  aiUsage: AiUsage
}

/** Fields of a submission that change after the sale. */
export type SubmissionPatch = Partial<
  Pick<
    SoldSpot,
    | 'status'
    | 'payer'
    | 'curatorWallet'
    | 'deadline'
    | 'escrowOpenTx'
    | 'escrowCloseTx'
    | 'decidedAt'
    | 'statusReason'
    | 'lastCycle'
    | 'termCheckedAt'
    | 'termPresent'
    | 'removedEarlyAt'
    | 'feedback'
    | 'artistRating'
    | 'artistRatedAt'
    | 'complaint'
    | 'payout'
    | 'funding'
  >
>

export class CycleChangedError extends Error {
  constructor() {
    super('the cycle changed while this purchase was in flight')
    this.name = 'CycleChangedError'
  }
}

/**
 * A free place in line for the next cycle of a full playlist. Nothing is paid
 * to join. When that cycle opens, the wallet gets the priority window to buy
 * any free spot through the normal x402 flow.
 */
export type WaitlistEntry = {
  id: string
  playlistId: string
  /** the cycle this entry waits for */
  cycle: number
  /** lowercase 0x address; only a payment from this wallet uses the priority */
  wallet: string
  trackUri: string
  term: Term
  /** optional way for the curator to reach the artist; never served publicly */
  contact: string | null
  createdAt: string
  /** 'claimed' once the wallet has bought a spot with its priority */
  status: 'waiting' | 'claimed'
  receiptId: string | null
}

export type WaitlistInput = {
  playlistId: string
  cycle: number
  wallet: string
  trackUri: string
  term: Term
  contact: string | null
}

export class WaitlistFullError extends Error {
  constructor() {
    super('this waitlist is full')
    this.name = 'WaitlistFullError'
  }
}

export type SpotifyPlaylistMeta = {
  playlistId: string
  name: string
  url: string
  ownerId: string
  followers: number | null
  /** items already on the playlist when the curator connected it */
  baseOffset: number
}

const NEW_PLACEMENT: Placement = {
  status: 'skipped',
  position: null,
  snapshotId: null,
  placedAt: null,
  error: null,
  reason: 'not attempted yet',
}

function newReceiptId(): string {
  return `rcpt_${randomUUID().replace(/-/g, '')}`
}

function buildReceipt(playlist: Playlist, input: SellInput, receiptId: string, addedAt: string): Receipt {
  return {
    status: 'pending_review',
    payer: input.payer,
    curatorWallet: input.curatorWallet,
    deadline: input.deadline,
    escrowOpenTx: null,
    escrowCloseTx: null,
    decidedAt: null,
    statusReason: null,
    cycle: playlist.cycle,
    holdsCycle: playlist.cycle,
    lastCycle: null,
    termCheckedAt: null,
    termPresent: null,
    removedEarlyAt: null,
    spot: input.spot,
    amountAtomic: input.amountAtomic,
    amount: input.amount,
    term: input.term,
    trackUri: input.trackUri,
    buyer: input.buyer,
    network: input.network,
    addedAt,
    receiptId,
    placement: { ...NEW_PLACEMENT },
    feedback: null,
    artistRating: null,
    artistRatedAt: null,
    aiUsage: input.aiUsage,
    complaint: null,
    payout: null,
    funding: null,
    id: receiptId,
    playlistId: playlist.id,
    currency: 'USDC',
    decimals: USDC_DECIMALS,
    paymentMethod: input.paymentMethod,
    paymentReference: input.paymentReference,
    settled: false,
  }
}

// --- pure reads over an already-loaded playlist -----------------------------

/** Submissions that hold a spot right now. */
export function activeSold(playlist: Playlist): SoldSpot[] {
  return playlist.sold.filter((s) => isActive(s.status))
}

export function isTaken(playlist: Playlist, spot: number): boolean {
  return playlist.sold.some((s) => s.spot === spot && isActive(s.status))
}

/** Lowest spot number still free in this cycle, or null when the cycle is full. */
export function nextFreeSpot(playlist: Playlist): number | null {
  for (let spot = 1; spot <= playlist.spotsPerCycle; spot += 1) {
    if (!isTaken(playlist, spot)) return spot
  }
  return null
}

export function spotsRemaining(playlist: Playlist): number {
  return playlist.spotsPerCycle - activeSold(playlist).length
}

/** Fields a curator can change on their playlist. */
export type PlaylistPatch = Partial<
  Pick<Playlist, 'name' | 'curatorWallet' | 'pricing' | 'cycleStartedAt' | 'genres' | 'aiPolicy' | 'payoutToken'>
>

export type NewPlaylist = { id: string; name: string; curator: string; curatorId: string; curatorWallet: string }

export class PlaylistExistsError extends Error {
  constructor(public readonly id: string) {
    super(`playlist "${id}" already exists`)
    this.name = 'PlaylistExistsError'
  }
}

/**
 * A playlist's review price. The v2 tier columns (tiers, term_multipliers) are
 * left in the database for history and no longer read.
 */
function pricingFromRow(reviewPrice: string | null): Pricing {
  return { reviewPrice: reviewPrice ?? DEFAULT_PRICING.reviewPrice }
}

function emptyPlaylist(input: NewPlaylist): Playlist {
  return {
    id: input.id,
    name: input.name,
    curator: input.curator,
    spotifyPlaylistId: null,
    spotifyPlaylistName: null,
    spotifyPlaylistUrl: null,
    spotifyOwnerId: null,
    spotifyFollowers: null,
    spotifyBaseOffset: 0,
    spotifyConnectedAt: null,
    cycle: 1,
    cycleStartedAt: new Date().toISOString(),
    status: 'open',
    spotsPerCycle: SPOTS_PER_CYCLE,
    curatorWallet: input.curatorWallet,
    curatorId: input.curatorId,
    pricing: DEFAULT_PRICING,
    genres: [],
    aiPolicy: 'open',
    payoutToken: 'USDC',
    sold: [],
  }
}

// --- in-memory backend ------------------------------------------------------

function seed(): {
  playlists: Map<string, Playlist>
  receipts: Map<string, Receipt>
  waitlist: Map<string, WaitlistEntry>
} {
  const demo: Playlist = {
    id: 'demo',
    name: 'Pitch402 Demo Cycle',
    curator: 'demo-curator',
    spotifyPlaylistId: null,
    spotifyPlaylistName: null,
    spotifyPlaylistUrl: null,
    spotifyOwnerId: null,
    spotifyFollowers: null,
    spotifyBaseOffset: 0,
    spotifyConnectedAt: null,
    cycle: 1,
    cycleStartedAt: new Date().toISOString(),
    status: 'open',
    spotsPerCycle: SPOTS_PER_CYCLE,
    curatorWallet: null,
    curatorId: null,
    pricing: DEFAULT_PRICING,
    genres: [],
    aiPolicy: 'open',
    payoutToken: 'USDC',
    sold: [],
  }
  return { playlists: new Map([[demo.id, demo]]), receipts: new Map(), waitlist: new Map() }
}

/**
 * Held on globalThis on purpose. Next bundles each route handler separately,
 * so a plain module-level Map gives every route its own copy. This survives a
 * hot reload and nothing else — which is why Supabase exists.
 */
const globalForStore = globalThis as unknown as { __pitch402Store?: ReturnType<typeof seed> }
const state = (globalForStore.__pitch402Store ??= seed())
// A store created by an older build in the same dev process has no waitlist.
state.waitlist ??= new Map()

const memory = {
  async listPlaylists(): Promise<Playlist[]> {
    return [...state.playlists.values()]
  },

  async getPlaylist(id: string): Promise<Playlist | undefined> {
    return state.playlists.get(id)
  },

  async getReceipt(id: string): Promise<Receipt | undefined> {
    return state.receipts.get(id)
  },

  async sellSpot(playlist: Playlist, input: SellInput): Promise<Receipt> {
    if (isTaken(playlist, input.spot)) throw new SpotTakenError(input.spot)
    const receipt = buildReceipt(playlist, input, newReceiptId(), new Date().toISOString())
    playlist.sold.push(receipt)
    if (spotsRemaining(playlist) === 0) playlist.status = 'full'
    state.receipts.set(receipt.id, receipt)
    return receipt
  },

  async releaseSpot(playlistId: string, receiptId: string): Promise<boolean> {
    const playlist = state.playlists.get(playlistId)
    if (!playlist) return false
    const index = playlist.sold.findIndex((s) => s.receiptId === receiptId)
    if (index === -1) return false
    playlist.sold.splice(index, 1)
    state.receipts.delete(receiptId)
    if (playlist.status === 'full') playlist.status = 'open'
    return true
  },

  async markReceiptSettled(receiptId: string, reference: string | null, payer: string | null): Promise<boolean> {
    const receipt = state.receipts.get(receiptId)
    if (!receipt) return false
    receipt.paymentReference = reference
    receipt.settled = true
    if (payer) receipt.payer = payer
    return true
  },

  async updateSubmission(playlistId: string, receiptId: string, patch: SubmissionPatch): Promise<void> {
    const playlist = state.playlists.get(playlistId)
    const sold = playlist?.sold.find((s) => s.receiptId === receiptId)
    if (sold) Object.assign(sold, patch)
    const receipt = state.receipts.get(receiptId)
    if (receipt && receipt !== sold) Object.assign(receipt, patch)
    if (playlist && playlist.status !== 'closed') {
      playlist.status = spotsRemaining(playlist) === 0 ? 'full' : 'open'
    }
  },

  async listUnfinished(): Promise<Receipt[]> {
    return [...state.receipts.values()].filter((r) => r.status === 'pending_review')
  },

  async createPlaylist(input: NewPlaylist): Promise<Playlist> {
    if (state.playlists.has(input.id)) throw new PlaylistExistsError(input.id)
    const playlist = emptyPlaylist(input)
    state.playlists.set(playlist.id, playlist)
    return playlist
  },

  async updatePlaylist(id: string, patch: PlaylistPatch): Promise<Playlist | null> {
    const playlist = state.playlists.get(id)
    if (!playlist) return null
    Object.assign(playlist, patch)
    return playlist
  },

  async claimPlaylist(id: string, curatorId: string, curatorWallet: string): Promise<void> {
    const playlist = state.playlists.get(id)
    if (playlist) Object.assign(playlist, { curatorId, curatorWallet })
  },

  async listSubmissions(playlistIds: string[]): Promise<Receipt[]> {
    return [...state.receipts.values()].filter((r) => playlistIds.includes(r.playlistId))
  },

  async listByPayer(wallet: string): Promise<Receipt[]> {
    const w = wallet.toLowerCase()
    return [...state.receipts.values()]
      .filter((r) => r.payer?.toLowerCase() === w)
      .sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt))
  },

  async setPlacement(playlistId: string, receiptId: string, placement: Placement): Promise<void> {
    const playlist = state.playlists.get(playlistId)
    const sold = playlist?.sold.find((s) => s.receiptId === receiptId)
    if (sold) sold.placement = placement
    const receipt = state.receipts.get(receiptId)
    if (receipt) receipt.placement = placement
  },

  async attachSpotifyPlaylist(playlistId: string, meta: SpotifyPlaylistMeta): Promise<Playlist | null> {
    const playlist = state.playlists.get(playlistId)
    if (!playlist) return null
    playlist.spotifyPlaylistId = meta.playlistId
    playlist.spotifyPlaylistName = meta.name
    playlist.spotifyPlaylistUrl = meta.url
    playlist.spotifyOwnerId = meta.ownerId
    playlist.spotifyFollowers = meta.followers
    playlist.spotifyBaseOffset = meta.baseOffset
    playlist.spotifyConnectedAt = new Date().toISOString()
    return playlist
  },

  async setSpotifyFollowers(playlistId: string, followers: number | null): Promise<void> {
    const playlist = state.playlists.get(playlistId)
    if (playlist) playlist.spotifyFollowers = followers
  },

  async advanceCycle(playlist: Playlist, to: number, startedAt: string): Promise<Playlist> {
    const stored = state.playlists.get(playlist.id) ?? playlist
    if (stored.cycle >= to) return stored
    for (const s of stored.sold) {
      const next = rollover(s, to)
      if (next === 'carry') s.holdsCycle = to
      else if (next === 'complete') {
        s.status = 'completed'
        s.statusReason = `term served through cycle ${s.lastCycle ?? s.holdsCycle}`
      }
    }
    stored.sold = stored.sold.filter((s) => s.holdsCycle === to)
    stored.cycle = to
    stored.cycleStartedAt = startedAt
    if (stored.status !== 'closed') stored.status = spotsRemaining(stored) === 0 ? 'full' : 'open'
    return stored
  },

  async listTermWork(): Promise<Receipt[]> {
    return [...state.receipts.values()].filter(needsTermCheck)
  },

  async joinWaitlist(input: WaitlistInput): Promise<{ entry: WaitlistEntry; created: boolean }> {
    const entries = [...state.waitlist.values()].filter((e) => e.playlistId === input.playlistId && e.cycle === input.cycle)
    const existing = entries.find((e) => e.wallet === input.wallet)
    if (existing) return { entry: existing, created: false }
    if (entries.length >= WAITLIST_MAX) throw new WaitlistFullError()
    const entry = newWaitlistEntry(input)
    state.waitlist.set(entry.id, entry)
    return { entry, created: true }
  },

  async listWaitlist(playlistId: string, cycle: number): Promise<WaitlistEntry[]> {
    return [...state.waitlist.values()]
      .filter((e) => e.playlistId === playlistId && e.cycle === cycle)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  },

  async setWaitlistClaim(id: string, receiptId: string | null): Promise<void> {
    const entry = state.waitlist.get(id)
    if (entry) Object.assign(entry, { status: receiptId ? 'claimed' : 'waiting', receiptId })
  },
}

/**
 * What a cycle change does to one submission:
 *   carry    — keeps its slot number in the new cycle: a review still in
 *              progress, or a v2 placement whose paid term covers the new cycle
 *   complete — a v2 placement whose paid term has ended
 *   leave    — everything else, including v3 decisions: they used their
 *              cycle's slot and are done
 */
export function rollover(s: SoldSpot, to: number): 'carry' | 'complete' | 'leave' {
  if (s.status === 'pending_review') return 'carry'
  if (s.status === 'placed' || s.status === 'legacy') {
    return (s.lastCycle ?? s.holdsCycle) >= to ? 'carry' : 'complete'
  }
  return 'leave'
}

/**
 * Submissions the daily check reads the curator's playlist for:
 *   - v2 placements, live or finished but still on Spotify (their paid term)
 *   - v3 accepted tracks on the playlist, for KEEP_WATCH_DAYS after they were
 *     added, so the public record can say whether curators keep what they accept
 */
export function needsTermCheck(r: Receipt, now = Date.now()): boolean {
  if (r.placement.status !== 'placed') return false
  if (r.status === 'placed' || r.status === 'completed') return true
  if (r.status !== 'accepted' || !r.placement.placedAt) return false
  return now - Date.parse(r.placement.placedAt) <= KEEP_WATCH_DAYS * 86_400_000
}

function newWaitlistEntry(input: WaitlistInput): WaitlistEntry {
  return {
    id: `wait_${randomUUID().replace(/-/g, '')}`,
    playlistId: input.playlistId,
    cycle: input.cycle,
    wallet: input.wallet,
    trackUri: input.trackUri,
    term: input.term,
    contact: input.contact,
    createdAt: new Date().toISOString(),
    status: 'waiting',
    receiptId: null,
  }
}

// --- postgres backend -------------------------------------------------------

type PlaylistRow = {
  id: string
  name: string
  curator: string
  cycle: number
  cycle_started_at: string
  status: string
  spots_per_cycle: number
  spotify_playlist_id: string | null
  spotify_playlist_name: string | null
  spotify_playlist_url: string | null
  spotify_owner_id: string | null
  spotify_followers: number | null
  spotify_base_offset: number
  spotify_connected_at: string | null
  curator_wallet: string | null
  curator_id: string | null
  review_price: string | null
  genres: string[] | null
  ai_policy: string | null
  payout_token: string | null
}

type SpotRow = {
  id: string
  playlist_id: string
  cycle: number
  spot: number
  amount_atomic: string
  amount: string
  term: string
  track_uri: string
  buyer: string | null
  network: string
  payment_method: string
  payment_reference: string | null
  settled: boolean
  added_at: string
  placement: Placement
  status: SubmissionStatus
  payer: string | null
  curator_wallet: string | null
  deadline: string | null
  escrow_open_tx: string | null
  escrow_close_tx: string | null
  decided_at: string | null
  status_reason: string | null
  holds_cycle: number | null
  last_cycle: number | null
  term_checked_at: string | null
  term_present: boolean | null
  removed_early_at: string | null
  feedback: { accepted: boolean; text: string; fit_rating: number | null; hash: string } | null
  artist_rating: number | null
  artist_rated_at: string | null
  ai_usage: string | null
  complaint: ComplaintRow | null
  payout: PayoutRow | null
  funding?: FundingRow | null
}

type FundingRow = { token: 'ETH'; tx: string; amount_in: string; usdc_out: string; swapped_at: string }

function toFunding(row: FundingRow | null | undefined): Funding | null {
  if (!row) return null
  return { token: row.token, tx: row.tx, amountIn: row.amount_in, usdcOut: row.usdc_out, swappedAt: row.swapped_at }
}

function fromFunding(f: Funding | null): FundingRow | null {
  if (!f) return null
  return { token: f.token, tx: f.tx, amount_in: f.amountIn, usdc_out: f.usdcOut, swapped_at: f.swappedAt }
}

type PayoutRow = {
  token: Payout['token']
  status: Payout['status']
  usdc_in: string | null
  amount_out: string | null
  min_out: string | null
  reason: string | null
}

function toPayout(row: PayoutRow | null | undefined): Payout | null {
  if (!row) return null
  return { token: row.token, status: row.status, usdcIn: row.usdc_in, amountOut: row.amount_out, minOut: row.min_out, reason: row.reason }
}

function fromPayout(p: Payout | null): PayoutRow | null {
  if (!p) return null
  return { token: p.token, status: p.status, usdc_in: p.usdcIn, amount_out: p.amountOut, min_out: p.minOut, reason: p.reason }
}

type ComplaintRow = {
  reason: ComplaintReason
  details: string | null
  filed_at: string
  signature: string
  status: ComplaintStatus
  resolved_at: string | null
  resolution_note: string | null
  refund_tx: string | null
}

function toComplaint(row: ComplaintRow | null | undefined): Complaint | null {
  if (!row) return null
  return {
    reason: row.reason,
    details: row.details,
    filedAt: row.filed_at,
    signature: row.signature,
    status: row.status,
    resolvedAt: row.resolved_at,
    resolutionNote: row.resolution_note,
    refundTx: row.refund_tx,
  }
}

function fromComplaint(c: Complaint | null): ComplaintRow | null {
  if (!c) return null
  return {
    reason: c.reason,
    details: c.details,
    filed_at: c.filedAt,
    signature: c.signature,
    status: c.status,
    resolved_at: c.resolvedAt,
    resolution_note: c.resolutionNote,
    refund_tx: c.refundTx,
  }
}

type WaitlistRow = {
  id: string
  playlist_id: string
  cycle: number
  wallet: string
  track_uri: string
  term: string
  contact: string | null
  created_at: string
  status: 'waiting' | 'claimed'
  receipt_id: string | null
}

function toWaitlist(row: WaitlistRow): WaitlistEntry {
  return {
    id: row.id,
    playlistId: row.playlist_id,
    cycle: row.cycle,
    wallet: row.wallet,
    trackUri: row.track_uri,
    term: row.term as Term,
    contact: row.contact,
    createdAt: row.created_at,
    status: row.status,
    receiptId: row.receipt_id,
  }
}

function toSold(row: SpotRow): SoldSpot {
  return {
    status: row.status,
    payer: row.payer,
    curatorWallet: row.curator_wallet,
    deadline: row.deadline,
    escrowOpenTx: row.escrow_open_tx,
    escrowCloseTx: row.escrow_close_tx,
    decidedAt: row.decided_at,
    statusReason: row.status_reason,
    cycle: row.cycle,
    holdsCycle: row.holds_cycle ?? row.cycle,
    lastCycle: row.last_cycle,
    termCheckedAt: row.term_checked_at,
    termPresent: row.term_present,
    removedEarlyAt: row.removed_early_at,
    spot: row.spot,
    amountAtomic: row.amount_atomic,
    amount: row.amount,
    term: row.term as Term,
    trackUri: row.track_uri,
    buyer: row.buyer,
    network: row.network as NetworkId,
    addedAt: row.added_at,
    receiptId: row.id,
    placement: row.placement,
    feedback: row.feedback
      ? { accepted: row.feedback.accepted, text: row.feedback.text, fitRating: row.feedback.fit_rating, hash: row.feedback.hash }
      : null,
    artistRating: row.artist_rating,
    artistRatedAt: row.artist_rated_at,
    aiUsage: (row.ai_usage ?? 'not_stated') as AiUsage,
    // Absent before migration 006 ran: read as "no complaint".
    complaint: toComplaint(row.complaint),
    // Absent before migration 007 ran: read as "not recorded".
    payout: toPayout(row.payout),
    // Absent before migration 008 ran: read as "not recorded".
    funding: toFunding(row.funding),
  }
}

function toReceipt(row: SpotRow): Receipt {
  return {
    ...toSold(row),
    id: row.id,
    playlistId: row.playlist_id,
    currency: 'USDC',
    decimals: USDC_DECIMALS,
    paymentMethod: row.payment_method as 'x402',
    paymentReference: row.payment_reference,
    settled: row.settled,
  }
}

function toPlaylist(row: PlaylistRow, sold: SoldSpot[]): Playlist {
  return {
    id: row.id,
    name: row.name,
    curator: row.curator,
    spotifyPlaylistId: row.spotify_playlist_id,
    spotifyPlaylistName: row.spotify_playlist_name,
    spotifyPlaylistUrl: row.spotify_playlist_url,
    spotifyOwnerId: row.spotify_owner_id,
    spotifyFollowers: row.spotify_followers,
    spotifyBaseOffset: row.spotify_base_offset,
    spotifyConnectedAt: row.spotify_connected_at,
    cycle: row.cycle,
    cycleStartedAt: row.cycle_started_at,
    status: row.status as Playlist['status'],
    spotsPerCycle: row.spots_per_cycle,
    curatorWallet: row.curator_wallet,
    curatorId: row.curator_id,
    pricing: pricingFromRow(row.review_price),
    genres: row.genres ?? [],
    aiPolicy: (row.ai_policy ?? 'open') as AiPolicy,
    payoutToken: isPayoutToken(row.payout_token) ? row.payout_token : 'USDC',
    sold: [...sold].sort((a, b) => a.spot - b.spot),
  }
}

/** Recompute `full` from what is actually sold, rather than tracking a counter. */
async function syncStatus(playlist: Playlist): Promise<void> {
  const next = spotsRemaining(playlist) <= 0 ? 'full' : 'open'
  if (playlist.status === 'closed' || playlist.status === next) return
  playlist.status = next
  await db().from('playlists').update({ status: next }).eq('id', playlist.id)
}

const postgres = {
  async listPlaylists(): Promise<Playlist[]> {
    const { data, error } = await db().from('playlists').select('*')
    if (error) throw new Error(`listPlaylists: ${error.message}`)
    const rows = (data ?? []) as PlaylistRow[]
    return Promise.all(
      rows.map(async (row) => toPlaylist(row, await loadSold(row.id, row.cycle))),
    )
  },

  async getPlaylist(id: string): Promise<Playlist | undefined> {
    const { data, error } = await db().from('playlists').select('*').eq('id', id).maybeSingle()
    if (error) throw new Error(`getPlaylist: ${error.message}`)
    if (!data) return undefined
    const row = data as PlaylistRow
    return toPlaylist(row, await loadSold(row.id, row.cycle))
  },

  async getReceipt(id: string): Promise<Receipt | undefined> {
    const { data, error } = await db().from('spots').select('*').eq('id', id).maybeSingle()
    if (error) throw new Error(`getReceipt: ${error.message}`)
    return data ? toReceipt(data as SpotRow) : undefined
  },

  /**
   * The race is settled here, by the database.
   *
   * Checking "is this spot free?" and then writing is two steps, and two
   * buyers can pass the check between them. The unique constraint on
   * (playlist_id, cycle, spot) makes the insert itself the check: exactly one
   * insert wins, the other comes back as a unique violation, and that becomes
   * a SpotTakenError — which the buy route turns into a 409 before x402
   * settles anything.
   */
  async sellSpot(playlist: Playlist, input: SellInput): Promise<Receipt> {
    const receipt = buildReceipt(playlist, input, newReceiptId(), new Date().toISOString())
    const { data, error } = await db()
      .from('spots')
      .insert({
        id: receipt.id,
        playlist_id: playlist.id,
        cycle: playlist.cycle,
        holds_cycle: playlist.cycle,
        spot: input.spot,
        amount_atomic: input.amountAtomic,
        amount: input.amount,
        term: input.term,
        track_uri: input.trackUri,
        buyer: input.buyer,
        network: input.network,
        payment_method: input.paymentMethod,
        payment_reference: input.paymentReference,
        settled: false,
        added_at: receipt.addedAt,
        placement: receipt.placement,
        status: receipt.status,
        payer: receipt.payer,
        curator_wallet: receipt.curatorWallet,
        deadline: receipt.deadline,
        ai_usage: receipt.aiUsage,
      })
      .select()
      .single()

    if (error) {
      if (isUniqueViolation(error)) throw new SpotTakenError(input.spot)
      // Raised by the spots insert trigger in 004_cycles_waitlist.sql.
      if (error.code === CYCLE_CHANGED) throw new CycleChangedError()
      throw new Error(`sellSpot: ${error.message}`)
    }

    const sold = toSold(data as SpotRow)
    playlist.sold.push(sold)
    playlist.sold.sort((a, b) => a.spot - b.spot)
    await syncStatus(playlist)
    return toReceipt(data as SpotRow)
  },

  async releaseSpot(playlistId: string, receiptId: string): Promise<boolean> {
    const { data, error } = await db().from('spots').delete().eq('id', receiptId).select()
    if (error) throw new Error(`releaseSpot: ${error.message}`)
    if (!data || data.length === 0) return false
    await db().from('settlements').delete().eq('receipt_id', receiptId)
    const playlist = await postgres.getPlaylist(playlistId)
    if (playlist) await syncStatus(playlist)
    return true
  },

  async markReceiptSettled(receiptId: string, reference: string | null, payer: string | null): Promise<boolean> {
    const { data, error } = await db()
      .from('spots')
      .update({ settled: true, payment_reference: reference, ...(payer ? { payer } : {}) })
      .eq('id', receiptId)
      .select()
    if (error) throw new Error(`markReceiptSettled: ${error.message}`)
    return (data ?? []).length > 0
  },

  async setPlacement(_playlistId: string, receiptId: string, placement: Placement): Promise<void> {
    const { error } = await db().from('spots').update({ placement }).eq('id', receiptId)
    if (error) throw new Error(`setPlacement: ${error.message}`)
  },

  async updateSubmission(playlistId: string, receiptId: string, patch: SubmissionPatch): Promise<void> {
    const row: Record<string, unknown> = {}
    if (patch.status !== undefined) row.status = patch.status
    if (patch.payer !== undefined) row.payer = patch.payer
    if (patch.curatorWallet !== undefined) row.curator_wallet = patch.curatorWallet
    if (patch.deadline !== undefined) row.deadline = patch.deadline
    if (patch.escrowOpenTx !== undefined) row.escrow_open_tx = patch.escrowOpenTx
    if (patch.escrowCloseTx !== undefined) row.escrow_close_tx = patch.escrowCloseTx
    if (patch.decidedAt !== undefined) row.decided_at = patch.decidedAt
    if (patch.statusReason !== undefined) row.status_reason = patch.statusReason
    if (patch.lastCycle !== undefined) row.last_cycle = patch.lastCycle
    if (patch.termCheckedAt !== undefined) row.term_checked_at = patch.termCheckedAt
    if (patch.termPresent !== undefined) row.term_present = patch.termPresent
    if (patch.removedEarlyAt !== undefined) row.removed_early_at = patch.removedEarlyAt
    if (patch.feedback !== undefined) {
      row.feedback = patch.feedback
        ? { accepted: patch.feedback.accepted, text: patch.feedback.text, fit_rating: patch.feedback.fitRating, hash: patch.feedback.hash }
        : null
    }
    if (patch.artistRating !== undefined) row.artist_rating = patch.artistRating
    if (patch.artistRatedAt !== undefined) row.artist_rated_at = patch.artistRatedAt
    if (patch.complaint !== undefined) row.complaint = fromComplaint(patch.complaint)
    if (patch.payout !== undefined) row.payout = fromPayout(patch.payout)
    if (patch.funding !== undefined) row.funding = fromFunding(patch.funding)
    const { error } = await db().from('spots').update(row).eq('id', receiptId)
    if (error) throw new Error(`updateSubmission: ${error.message}`)
    if (patch.status !== undefined) {
      const playlist = await postgres.getPlaylist(playlistId)
      if (playlist) await syncStatus(playlist)
    }
  },

  async listUnfinished(): Promise<Receipt[]> {
    const { data, error } = await db().from('spots').select('*').eq('status', 'pending_review')
    if (error) throw new Error(`listUnfinished: ${error.message}`)
    return (data ?? []).map((row) => toReceipt(row as SpotRow))
  },

  async createPlaylist(input: NewPlaylist): Promise<Playlist> {
    const { error } = await db().from('playlists').insert({
      id: input.id,
      name: input.name,
      curator: input.curator,
      curator_id: input.curatorId,
      curator_wallet: input.curatorWallet,
    })
    if (error) {
      if (isUniqueViolation(error)) throw new PlaylistExistsError(input.id)
      throw new Error(`createPlaylist: ${error.message}`)
    }
    return (await postgres.getPlaylist(input.id))!
  },

  async updatePlaylist(id: string, patch: PlaylistPatch): Promise<Playlist | null> {
    const row: Record<string, unknown> = {}
    if (patch.name !== undefined) row.name = patch.name
    if (patch.curatorWallet !== undefined) row.curator_wallet = patch.curatorWallet
    if (patch.pricing !== undefined) row.review_price = patch.pricing.reviewPrice
    if (patch.genres !== undefined) row.genres = patch.genres
    if (patch.aiPolicy !== undefined) row.ai_policy = patch.aiPolicy
    if (patch.payoutToken !== undefined) row.payout_token = patch.payoutToken
    if (patch.cycleStartedAt !== undefined) row.cycle_started_at = patch.cycleStartedAt
    const { error } = await db().from('playlists').update(row).eq('id', id)
    if (error) throw new Error(`updatePlaylist: ${error.message}`)
    return (await postgres.getPlaylist(id)) ?? null
  },

  async claimPlaylist(id: string, curatorId: string, curatorWallet: string): Promise<void> {
    const { error } = await db()
      .from('playlists')
      .update({ curator_id: curatorId, curator_wallet: curatorWallet })
      .eq('id', id)
      .is('curator_id', null)
    if (error) throw new Error(`claimPlaylist: ${error.message}`)
  },

  async listSubmissions(playlistIds: string[]): Promise<Receipt[]> {
    if (playlistIds.length === 0) return []
    const { data, error } = await db()
      .from('spots')
      .select('*')
      .in('playlist_id', playlistIds)
      .order('added_at', { ascending: false })
      .limit(500)
    if (error) throw new Error(`listSubmissions: ${error.message}`)
    return (data ?? []).map((row) => toReceipt(row as SpotRow))
  },

  async listByPayer(wallet: string): Promise<Receipt[]> {
    // ilike without wildcards is a case-insensitive equals: payers are stored
    // checksummed, people paste lowercase. A hex address holds no % or _.
    const { data, error } = await db()
      .from('spots')
      .select('*')
      .ilike('payer', wallet)
      .order('added_at', { ascending: false })
      .limit(200)
    if (error) throw new Error(`listByPayer: ${error.message}`)
    return (data ?? []).map((row) => toReceipt(row as SpotRow))
  },

  async attachSpotifyPlaylist(playlistId: string, meta: SpotifyPlaylistMeta): Promise<Playlist | null> {
    const { error } = await db()
      .from('playlists')
      .update({
        spotify_playlist_id: meta.playlistId,
        spotify_playlist_name: meta.name,
        spotify_playlist_url: meta.url,
        spotify_owner_id: meta.ownerId,
        spotify_followers: meta.followers,
        spotify_base_offset: meta.baseOffset,
        spotify_connected_at: new Date().toISOString(),
      })
      .eq('id', playlistId)
    if (error) throw new Error(`attachSpotifyPlaylist: ${error.message}`)
    return (await postgres.getPlaylist(playlistId)) ?? null
  },

  async setSpotifyFollowers(playlistId: string, followers: number | null): Promise<void> {
    const { error } = await db().from('playlists').update({ spotify_followers: followers }).eq('id', playlistId)
    if (error) throw new Error(`setSpotifyFollowers: ${error.message}`)
  },

  /**
   * One transaction in Postgres (pitch402_advance_cycle, last
   * redefined in 005_pay_for_decision.sql): it locks the playlist row, rolls submissions
   * over or completes them, and moves the cycle. Two servers advancing the
   * same playlist at once do the work once; the second sees the new cycle and
   * does nothing.
   */
  async advanceCycle(playlist: Playlist, to: number, startedAt: string): Promise<Playlist> {
    const { error } = await db().rpc('pitch402_advance_cycle', {
      p_playlist: playlist.id,
      p_from: playlist.cycle,
      p_to: to,
      p_started: startedAt,
    })
    if (error) throw new Error(`advanceCycle: ${error.message}`)
    const fresh = await postgres.getPlaylist(playlist.id)
    if (!fresh) return playlist
    await syncStatus(fresh)
    return fresh
  },

  async listTermWork(): Promise<Receipt[]> {
    const { data, error } = await db()
      .from('spots')
      .select('*')
      .in('status', ['placed', 'completed', 'accepted'])
      .eq('placement->>status', 'placed')
    if (error) throw new Error(`listTermWork: ${error.message}`)
    return (data ?? []).map((row) => toReceipt(row as SpotRow)).filter((r) => needsTermCheck(r))
  },

  async joinWaitlist(input: WaitlistInput): Promise<{ entry: WaitlistEntry; created: boolean }> {
    const existing = await waitlistEntryFor(input.playlistId, input.cycle, input.wallet)
    if (existing) return { entry: existing, created: false }
    const { count, error: countError } = await db()
      .from('waitlist')
      .select('id', { count: 'exact', head: true })
      .eq('playlist_id', input.playlistId)
      .eq('cycle', input.cycle)
    if (countError) throw new Error(`joinWaitlist: ${countError.message}`)
    if ((count ?? 0) >= WAITLIST_MAX) throw new WaitlistFullError()
    const entry = newWaitlistEntry(input)
    const { error } = await db().from('waitlist').insert({
      id: entry.id,
      playlist_id: entry.playlistId,
      cycle: entry.cycle,
      wallet: entry.wallet,
      track_uri: entry.trackUri,
      term: entry.term,
      contact: entry.contact,
      created_at: entry.createdAt,
      status: entry.status,
    })
    if (error) {
      // Same wallet joining twice at once: the unique index picks one.
      if (isUniqueViolation(error)) {
        const winner = await waitlistEntryFor(input.playlistId, input.cycle, input.wallet)
        if (winner) return { entry: winner, created: false }
      }
      throw new Error(`joinWaitlist: ${error.message}`)
    }
    return { entry, created: true }
  },

  async listWaitlist(playlistId: string, cycle: number): Promise<WaitlistEntry[]> {
    const { data, error } = await db()
      .from('waitlist')
      .select('*')
      .eq('playlist_id', playlistId)
      .eq('cycle', cycle)
      .order('created_at', { ascending: true })
      .limit(WAITLIST_MAX)
    if (error) throw new Error(`listWaitlist: ${error.message}`)
    return (data ?? []).map((row) => toWaitlist(row as WaitlistRow))
  },

  async setWaitlistClaim(id: string, receiptId: string | null): Promise<void> {
    const { error } = await db()
      .from('waitlist')
      .update({ status: receiptId ? 'claimed' : 'waiting', receipt_id: receiptId })
      .eq('id', id)
    if (error) throw new Error(`setWaitlistClaim: ${error.message}`)
  },
}

/** SQLSTATE raised when a sale targets a cycle that has already ended. */
const CYCLE_CHANGED = 'P0402'

async function waitlistEntryFor(playlistId: string, cycle: number, wallet: string): Promise<WaitlistEntry | null> {
  const { data, error } = await db()
    .from('waitlist')
    .select('*')
    .eq('playlist_id', playlistId)
    .eq('cycle', cycle)
    .eq('wallet', wallet)
    .maybeSingle()
  if (error) throw new Error(`waitlist: ${error.message}`)
  return data ? toWaitlist(data as WaitlistRow) : null
}

/** Every submission held in this cycle, including 3m/1y placements rolled in from earlier ones. */
async function loadSold(playlistId: string, cycle: number): Promise<SoldSpot[]> {
  const { data, error } = await db()
    .from('spots')
    .select('*')
    .eq('playlist_id', playlistId)
    .eq('holds_cycle', cycle)
    .order('spot', { ascending: true })
  if (error) throw new Error(`loadSold: ${error.message}`)
  return (data ?? []).map((row) => toSold(row as SpotRow))
}

// --- the API the routes use -------------------------------------------------

function backend() {
  return dbEnabled() ? postgres : memory
}

/** Which store is in use, so the API can say so rather than let people guess. */
export function storageBackend(): 'supabase' | 'memory' {
  return dbEnabled() ? 'supabase' : 'memory'
}

/**
 * Every read of a playlist moves it to its current cycle first. Cycles are a
 * fixed length, so "which cycle is it?" is a function of the clock; nothing
 * has to be scheduled for a cycle to end on time. A server that was idle for
 * several cycles jumps straight to the current one.
 */
async function current(playlist: Playlist): Promise<Playlist> {
  const length = cycleLengthMs()
  const started = Date.parse(playlist.cycleStartedAt)
  const elapsed = Math.floor((Date.now() - started) / length)
  if (!Number.isFinite(elapsed) || elapsed < 1) return playlist
  const startedAt = new Date(started + elapsed * length).toISOString()
  return backend().advanceCycle(playlist, playlist.cycle + elapsed, startedAt)
}

export const listPlaylists = async (): Promise<Playlist[]> =>
  Promise.all((await backend().listPlaylists()).map(current))

export const getPlaylist = async (id: string): Promise<Playlist | undefined> => {
  const playlist = await backend().getPlaylist(id)
  return playlist ? current(playlist) : undefined
}
export const getReceipt = (id: string): Promise<Receipt | undefined> => backend().getReceipt(id)

/**
 * Take a spot. Throws SpotTakenError if it was claimed first — on Supabase
 * that decision is made by a unique constraint, so it is correct even when two
 * buyers arrive at the same instant.
 */
export const sellSpot = (playlist: Playlist, input: SellInput): Promise<Receipt> =>
  backend().sellSpot(playlist, input)

/**
 * Undo a sale. Used when a payment is verified but settlement then fails, so a
 * spot is never held against money that never moved.
 */
export const releaseSpot = (playlistId: string, receiptId: string): Promise<boolean> =>
  backend().releaseSpot(playlistId, receiptId)

/** Record the settlement transaction once the facilitator confirms it. */
export const markReceiptSettled = (
  receiptId: string,
  reference: string | null,
  payer: string | null = null,
): Promise<boolean> => backend().markReceiptSettled(receiptId, reference, payer)

/** Move a submission through its review lifecycle. */
export const updateSubmission = (playlistId: string, receiptId: string, patch: SubmissionPatch): Promise<void> =>
  backend().updateSubmission(playlistId, receiptId, patch)

/** Submissions still waiting on the curator or on verification, across every playlist. */
export const listUnfinished = (): Promise<Receipt[]> => backend().listUnfinished()

/** Open a new playlist owned by a curator. Throws PlaylistExistsError when the id is taken. */
export const createPlaylist = (input: NewPlaylist): Promise<Playlist> => backend().createPlaylist(input)

/** Rename, re-price, or change the payout wallet of a playlist. */
export const updatePlaylist = (id: string, patch: PlaylistPatch): Promise<Playlist | null> =>
  backend().updatePlaylist(id, patch)

/** Give an unowned playlist (the demo) to a curator. Never takes one from another curator. */
export const claimPlaylist = (id: string, curatorId: string, curatorWallet: string): Promise<void> =>
  backend().claimPlaylist(id, curatorId, curatorWallet)

/** Every submission on these playlists, newest first. */
export const listSubmissions = (playlistIds: string[]): Promise<Receipt[]> => backend().listSubmissions(playlistIds)

/**
 * Every review a wallet paid for, newest first. Matched on the settled payer
 * (who signed the USDC payment), not the self-declared buyer field.
 */
export const listByPayer = (wallet: string): Promise<Receipt[]> => backend().listByPayer(wallet)

/** Record the outcome of a Spotify write against the sale. */
export const setPlacement = (playlistId: string, receiptId: string, placement: Placement): Promise<void> =>
  backend().setPlacement(playlistId, receiptId, placement)

/** Point a Pitch402 cycle at a curator-owned Spotify playlist. */
export const attachSpotifyPlaylist = (playlistId: string, meta: SpotifyPlaylistMeta): Promise<Playlist | null> =>
  backend().attachSpotifyPlaylist(playlistId, meta)

/** Follower count, refreshed from Spotify. The one audience number the Web API gives us. */
export const setSpotifyFollowers = (playlistId: string, followers: number | null): Promise<void> =>
  backend().setSpotifyFollowers(playlistId, followers)

/**
 * Placements the daily term sweep has to look at: live ones, to confirm the
 * track is still on the playlist, and finished ones that are still on it, to
 * take them off.
 */
export const listTermWork = (): Promise<Receipt[]> => backend().listTermWork()

/** Join a cycle's waitlist. Joining twice returns the first entry. Throws WaitlistFullError at WAITLIST_MAX. */
export const joinWaitlist = (input: WaitlistInput): Promise<{ entry: WaitlistEntry; created: boolean }> =>
  backend().joinWaitlist(input)

/** A cycle's waitlist, oldest first. */
export const listWaitlist = (playlistId: string, cycle: number): Promise<WaitlistEntry[]> =>
  backend().listWaitlist(playlistId, cycle)

/** Mark a waitlist entry as used by a purchase, or give it back when that purchase did not settle. */
export const setWaitlistClaim = (id: string, receiptId: string | null): Promise<void> =>
  backend().setWaitlistClaim(id, receiptId)

/** Ids of the playlists a curator owns, without loading their inventory. */
export async function playlistIdsForCurator(curatorId: string): Promise<string[]> {
  if (!dbEnabled()) {
    return [...state.playlists.values()].filter((p) => p.curatorId === curatorId).map((p) => p.id)
  }
  const { data, error } = await db().from('playlists').select('id').eq('curator_id', curatorId)
  if (error) throw new Error(`playlistIdsForCurator: ${error.message}`)
  return (data ?? []).map((row) => (row as { id: string }).id)
}
