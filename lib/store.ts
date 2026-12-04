import { randomUUID } from 'node:crypto'
import {
  DEFAULT_PRICING,
  SPOTS_PER_CYCLE,
  USDC_DECIMALS,
  type NetworkId,
  type Pricing,
  type Term,
  type Tier,
} from '@/config/pitch402.config'
import { serializePricing } from '@/lib/pricing'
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
   */
  status: 'placed' | 'failed' | 'skipped'
  /** zero-based index we asked Spotify to insert at, or null when nothing was written */
  position: number | null
  /** Spotify's snapshot id for the version of the playlist we created */
  snapshotId: string | null
  placedAt: string | null
  error: string | null
  reason: string | null
}

/**
 * Where a paid review stands. The spot is held while a review is active and
 * freed when it ends without a placement.
 *
 *   pending_review — paid and escrowed, the curator has not decided
 *   accepted       — the curator said yes, the track is not verified on the playlist yet
 *   placed         — verified on the playlist, escrow released to the curator
 *   rejected       — the curator said no, the artist was refunded
 *   expired        — the deadline passed without a verified placement, the artist was refunded
 *   legacy         — sold under v1 (paid placement, no escrow)
 */
export type SubmissionStatus = 'pending_review' | 'accepted' | 'placed' | 'rejected' | 'expired' | 'legacy'

/** Statuses that hold a spot. */
export const ACTIVE_STATUSES: SubmissionStatus[] = ['pending_review', 'accepted', 'placed', 'legacy']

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
}

export type Receipt = SoldSpot & {
  id: string
  playlistId: string
  cycle: number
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
  status: 'open' | 'full' | 'closed'
  spotsPerCycle: number
  /** where accepted reviews pay out; falls back to PITCH402_CURATOR_WALLET */
  curatorWallet: string | null
  /** the curator account that owns this playlist, or null for an unclaimed one */
  curatorId: string | null
  /** this playlist's prices; DEFAULT_PRICING until the curator edits them */
  pricing: Pricing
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
}

/** Fields of a submission that change after the sale. */
export type SubmissionPatch = Partial<
  Pick<
    SoldSpot,
    'status' | 'payer' | 'curatorWallet' | 'deadline' | 'escrowOpenTx' | 'escrowCloseTx' | 'decidedAt' | 'statusReason'
  >
>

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
    id: receiptId,
    playlistId: playlist.id,
    cycle: playlist.cycle,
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

/**
 * Lowest free spot inside one price band, or null when the band is sold out.
 * This is what a tier selection resolves to: the buyer picks the price, and the
 * cheapest unsold position at that price is what they are quoted.
 */
export function firstFreeSpotInTier(playlist: Playlist, tier: Tier): number | null {
  const last = Math.min(tier.to, playlist.spotsPerCycle)
  for (let spot = tier.from; spot <= last; spot += 1) {
    if (!isTaken(playlist, spot)) return spot
  }
  return null
}

/** How many spots in this band are still free. */
export function tierRemaining(playlist: Playlist, tier: Tier): number {
  const last = Math.min(tier.to, playlist.spotsPerCycle)
  let free = 0
  for (let spot = tier.from; spot <= last; spot += 1) {
    if (!isTaken(playlist, spot)) free += 1
  }
  return free
}

/**
 * Where a spot's track belongs in the Spotify playlist right now.
 *
 * Not `spot - 1`: spots sell out of order, so spot 40 may be the first thing
 * ever placed. The index is the base offset plus however many lower-numbered
 * spots are already on the playlist, which keeps the playlist in spot order
 * whatever order the sales arrive in, and is never past the end of the list —
 * a position past the end is an error from Spotify.
 */
export function placementIndex(playlist: Playlist, spot: number): number {
  const placedBefore = playlist.sold.filter((s) => s.spot < spot && s.placement.status === 'placed').length
  return playlist.spotifyBaseOffset + placedBefore
}

/** Tier ladder and term multipliers as served to agents: a playlist's own, or the defaults. */
export function publicTerms(pricing: Pricing = DEFAULT_PRICING) {
  return serializePricing(pricing)
}

/** Fields a curator can change on their playlist. */
export type PlaylistPatch = Partial<Pick<Playlist, 'name' | 'curatorWallet' | 'pricing'>>

export type NewPlaylist = { id: string; name: string; curator: string; curatorId: string; curatorWallet: string }

export class PlaylistExistsError extends Error {
  constructor(public readonly id: string) {
    super(`playlist "${id}" already exists`)
    this.name = 'PlaylistExistsError'
  }
}

/** Stored form of a playlist's pricing: just the prices, so the fixed bands never drift. */
function pricingToRow(pricing: Pricing) {
  return {
    tiers: Object.fromEntries(pricing.tiers.map((t) => [t.id, t.price])),
    term_multipliers: pricing.termMultipliers,
  }
}

function pricingFromRow(tiers: Record<string, string> | null, multipliers: Record<string, number> | null): Pricing {
  return {
    tiers: DEFAULT_PRICING.tiers.map((t) => (tiers?.[t.id] ? { ...t, price: tiers[t.id] } : t)),
    termMultipliers: { ...DEFAULT_PRICING.termMultipliers, ...(multipliers ?? {}) } as Pricing['termMultipliers'],
  }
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
    status: 'open',
    spotsPerCycle: SPOTS_PER_CYCLE,
    curatorWallet: input.curatorWallet,
    curatorId: input.curatorId,
    pricing: DEFAULT_PRICING,
    sold: [],
  }
}

// --- in-memory backend ------------------------------------------------------

function seed(): { playlists: Map<string, Playlist>; receipts: Map<string, Receipt> } {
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
    status: 'open',
    spotsPerCycle: SPOTS_PER_CYCLE,
    curatorWallet: null,
    curatorId: null,
    pricing: DEFAULT_PRICING,
    sold: [],
  }
  return { playlists: new Map([[demo.id, demo]]), receipts: new Map() }
}

/**
 * Held on globalThis on purpose. Next bundles each route handler separately,
 * so a plain module-level Map gives every route its own copy. This survives a
 * hot reload and nothing else — which is why Supabase exists.
 */
const globalForStore = globalThis as unknown as { __pitch402Store?: ReturnType<typeof seed> }
const state = (globalForStore.__pitch402Store ??= seed())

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
    return [...state.receipts.values()].filter((r) => r.status === 'pending_review' || r.status === 'accepted')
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
}

// --- postgres backend -------------------------------------------------------

type PlaylistRow = {
  id: string
  name: string
  curator: string
  cycle: number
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
  tiers: Record<string, string> | null
  term_multipliers: Record<string, number> | null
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
  }
}

function toReceipt(row: SpotRow): Receipt {
  return {
    ...toSold(row),
    id: row.id,
    playlistId: row.playlist_id,
    cycle: row.cycle,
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
    status: row.status as Playlist['status'],
    spotsPerCycle: row.spots_per_cycle,
    curatorWallet: row.curator_wallet,
    curatorId: row.curator_id,
    pricing: pricingFromRow(row.tiers, row.term_multipliers),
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
      })
      .select()
      .single()

    if (error) {
      if (isUniqueViolation(error)) throw new SpotTakenError(input.spot)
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
    const { error } = await db().from('spots').update(row).eq('id', receiptId)
    if (error) throw new Error(`updateSubmission: ${error.message}`)
    if (patch.status !== undefined) {
      const playlist = await postgres.getPlaylist(playlistId)
      if (playlist) await syncStatus(playlist)
    }
  },

  async listUnfinished(): Promise<Receipt[]> {
    const { data, error } = await db().from('spots').select('*').in('status', ['pending_review', 'accepted'])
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
    if (patch.pricing !== undefined) Object.assign(row, pricingToRow(patch.pricing))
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
}

async function loadSold(playlistId: string, cycle: number): Promise<SoldSpot[]> {
  const { data, error } = await db()
    .from('spots')
    .select('*')
    .eq('playlist_id', playlistId)
    .eq('cycle', cycle)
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

export const listPlaylists = (): Promise<Playlist[]> => backend().listPlaylists()
export const getPlaylist = (id: string): Promise<Playlist | undefined> => backend().getPlaylist(id)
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

/** Record the outcome of a Spotify write against the sale. */
export const setPlacement = (playlistId: string, receiptId: string, placement: Placement): Promise<void> =>
  backend().setPlacement(playlistId, receiptId, placement)

/** Point a Pitch402 cycle at a curator-owned Spotify playlist. */
export const attachSpotifyPlaylist = (playlistId: string, meta: SpotifyPlaylistMeta): Promise<Playlist | null> =>
  backend().attachSpotifyPlaylist(playlistId, meta)

/** Follower count, refreshed from Spotify. The one audience number the Web API gives us. */
export const setSpotifyFollowers = (playlistId: string, followers: number | null): Promise<void> =>
  backend().setSpotifyFollowers(playlistId, followers)
