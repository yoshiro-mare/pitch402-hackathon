import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import type { NextRequest } from 'next/server'
import { createPublicClient, getAddress, http, type Address, type Hex } from 'viem'
import { baseSepolia } from 'viem/chains'
import { generateSiweNonce, parseSiweMessage, verifySiweMessage } from 'viem/siwe'
import { NETWORKS } from '@/config/pitch402.config'
import { db, dbEnabled } from '@/lib/db'
import { error } from '@/lib/http'
import type { Playlist } from '@/lib/store'

/**
 * Curator accounts.
 *
 * A curator is a wallet. They sign in with it (Sign-In with Ethereum), which
 * gives them a session token. From a session they can mint agent keys, so
 * their own agent can review submissions without holding the wallet.
 *
 * Every credential is a random bearer token sent as `Authorization: Bearer`.
 * Only its sha256 is stored, so a database leak does not leak working tokens.
 *
 * PITCH402_CURATOR_TOKEN still works as an operator override that can act on
 * any playlist. It is for running the demo and for support, not for curators.
 */

export type Curator = { id: string; wallet: Address; name: string | null; createdAt: string }

export type Auth =
  | { kind: 'admin' }
  | { kind: 'session' | 'agent'; curator: Curator; tokenHash: string }

export type AgentKey = {
  id: string
  label: string | null
  prefix: string
  createdAt: string
  revokedAt: string | null
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000
const NONCE_TTL_MS = 10 * 60 * 1000
const SIWE_CHAIN_ID = NETWORKS['base-sepolia'].chainId

export class AuthError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'AuthError'
  }
}

// --- tokens ------------------------------------------------------------------

const hash = (token: string) => createHash('sha256').update(token).digest('hex')
const keyId = (tokenHash: string) => `key_${tokenHash.slice(0, 16)}`

function newToken(kind: 'session' | 'agent'): string {
  return `p402_${kind === 'session' ? 's' : 'k'}_${randomBytes(32).toString('base64url')}`
}

function bearer(req: NextRequest): string | null {
  const header = req.headers.get('authorization') ?? ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() || null : null
}

function isAdminToken(given: string): boolean {
  const expected = process.env.PITCH402_CURATOR_TOKEN?.trim()
  if (!expected) return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

// --- storage -----------------------------------------------------------------

type TokenRow = {
  token_hash: string
  curator_id: string
  kind: 'session' | 'agent'
  label: string | null
  prefix: string
  created_at: string
  expires_at: string | null
  revoked_at: string | null
}
type CuratorRow = { id: string; wallet: string; name: string | null; created_at: string }

const toCurator = (r: CuratorRow): Curator => ({
  id: r.id,
  wallet: getAddress(r.wallet),
  name: r.name,
  createdAt: r.created_at,
})

/** Dev-only fallback when Supabase is not configured. Lost on restart. */
const mem = ((globalThis as unknown as { __pitch402Auth?: MemAuth }).__pitch402Auth ??= {
  nonces: new Map(),
  curators: new Map(),
  tokens: new Map(),
})
type MemAuth = { nonces: Map<string, number>; curators: Map<string, CuratorRow>; tokens: Map<string, TokenRow> }

async function saveNonce(nonce: string): Promise<void> {
  if (!dbEnabled()) return void mem.nonces.set(nonce, Date.now())
  const { error } = await db().from('siwe_nonces').insert({ nonce })
  if (error) throw new Error(`saveNonce: ${error.message}`)
  // Opportunistic cleanup; failures here do not matter.
  await db().from('siwe_nonces').delete().lt('created_at', new Date(Date.now() - NONCE_TTL_MS).toISOString())
}

/** Removes the nonce and says whether it was there and fresh. One use only. */
async function takeNonce(nonce: string): Promise<boolean> {
  if (!dbEnabled()) {
    const at = mem.nonces.get(nonce)
    mem.nonces.delete(nonce)
    return at !== undefined && Date.now() - at < NONCE_TTL_MS
  }
  const { data, error } = await db().from('siwe_nonces').delete().eq('nonce', nonce).select('created_at')
  if (error) throw new Error(`takeNonce: ${error.message}`)
  const row = data?.[0] as { created_at: string } | undefined
  return !!row && Date.now() - Date.parse(row.created_at) < NONCE_TTL_MS
}

async function findOrCreateCurator(wallet: Address): Promise<Curator> {
  const lower = wallet.toLowerCase()
  if (!dbEnabled()) {
    const existing = [...mem.curators.values()].find((c) => c.wallet === lower)
    if (existing) return toCurator(existing)
    const row = { id: `cur_${randomUUID().slice(0, 12)}`, wallet: lower, name: null, created_at: new Date().toISOString() }
    mem.curators.set(row.id, row)
    return toCurator(row)
  }
  // Insert if new; a concurrent sign-in for the same wallet loses the race harmlessly.
  await db()
    .from('curators')
    .upsert({ id: `cur_${randomUUID().slice(0, 12)}`, wallet: lower }, { onConflict: 'wallet', ignoreDuplicates: true })
  const { data, error } = await db().from('curators').select('*').eq('wallet', lower).single()
  if (error || !data) throw new Error(`findOrCreateCurator: ${error?.message ?? 'not found'}`)
  return toCurator(data as CuratorRow)
}

/** A curator by account id (cur_…) or wallet, for public profiles. Never creates one. */
export async function findCurator(idOrWallet: string): Promise<Curator | null> {
  const key = idOrWallet.trim()
  const byWallet = /^0x[0-9a-fA-F]{40}$/.test(key)
  const value = byWallet ? key.toLowerCase() : key
  if (!dbEnabled()) {
    const row = [...mem.curators.values()].find((c) => (byWallet ? c.wallet === value : c.id === value))
    return row ? toCurator(row) : null
  }
  const { data, error } = await db().from('curators').select('*').eq(byWallet ? 'wallet' : 'id', value).maybeSingle()
  if (error) throw new Error(`findCurator: ${error.message}`)
  return data ? toCurator(data as CuratorRow) : null
}

async function insertToken(row: TokenRow): Promise<void> {
  if (!dbEnabled()) return void mem.tokens.set(row.token_hash, row)
  const { error } = await db().from('curator_tokens').insert(row)
  if (error) throw new Error(`insertToken: ${error.message}`)
}

async function lookupToken(tokenHash: string): Promise<{ token: TokenRow; curator: Curator } | null> {
  if (!dbEnabled()) {
    const token = mem.tokens.get(tokenHash)
    const curator = token && mem.curators.get(token.curator_id)
    return token && curator ? { token, curator: toCurator(curator) } : null
  }
  const { data, error } = await db()
    .from('curator_tokens')
    .select('*, curators(*)')
    .eq('token_hash', tokenHash)
    .maybeSingle()
  if (error) throw new Error(`lookupToken: ${error.message}`)
  if (!data) return null
  const { curators, ...token } = data as TokenRow & { curators: CuratorRow }
  return { token, curator: toCurator(curators) }
}

// --- sign-in -----------------------------------------------------------------

export async function issueNonce(): Promise<string> {
  const nonce = generateSiweNonce()
  await saveNonce(nonce)
  return nonce
}

/** The message the curator's wallet signs. The dashboard builds the same one. */
export function siweParams(host: string, uri: string) {
  return {
    domain: host,
    uri,
    chainId: SIWE_CHAIN_ID,
    version: '1' as const,
    statement: 'Sign in to Pitch402 as a curator. This costs nothing and sends no transaction.',
  }
}

const makeClient = () =>
  createPublicClient({ chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC_URL || undefined) })
let publicClient: ReturnType<typeof makeClient> | null = null
const chainClient = () => (publicClient ??= makeClient())

/**
 * Check a signed SIWE message and start a session. The message must name this
 * host, Base Sepolia, and a nonce we issued that has not been used. Smart
 * wallets work too: verification falls back to ERC-1271/6492 onchain.
 */
export async function signIn(input: { message: string; signature: Hex; host: string }) {
  const fields = parseSiweMessage(input.message)
  if (!fields.address || !fields.nonce) throw new AuthError(400, 'invalid_message', 'Not a Sign-In with Ethereum message.')
  if (fields.domain !== input.host) {
    throw new AuthError(400, 'wrong_domain', `The message is for "${fields.domain}", not "${input.host}".`)
  }
  if (fields.chainId !== SIWE_CHAIN_ID) {
    throw new AuthError(400, 'wrong_chain', `Sign in on Base Sepolia (chain ${SIWE_CHAIN_ID}).`)
  }
  if (!(await takeNonce(fields.nonce))) {
    throw new AuthError(401, 'invalid_nonce', 'This nonce is unknown, used or expired. Request a new one.')
  }
  const valid = await verifySiweMessage(chainClient(), {
    message: input.message,
    signature: input.signature,
    domain: input.host,
    nonce: fields.nonce,
  })
  if (!valid) throw new AuthError(401, 'invalid_signature', 'The signature does not match the message and address.')

  const curator = await findOrCreateCurator(getAddress(fields.address))
  const token = newToken('session')
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString()
  await insertToken({
    token_hash: hash(token),
    curator_id: curator.id,
    kind: 'session',
    label: null,
    prefix: token.slice(0, 12),
    created_at: new Date().toISOString(),
    expires_at: expiresAt,
    revoked_at: null,
  })
  return { curator, token, expiresAt }
}

// --- request auth ------------------------------------------------------------

/** Who is calling, or null. Expired and revoked tokens count as no one. */
export async function authenticate(req: NextRequest): Promise<Auth | null> {
  const token = bearer(req)
  if (!token) return null
  if (isAdminToken(token)) return { kind: 'admin' }
  if (!token.startsWith('p402_')) return null
  const tokenHash = hash(token)
  const found = await lookupToken(tokenHash)
  if (!found) return null
  const { token: row, curator } = found
  if (row.revoked_at) return null
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return null
  return { kind: row.kind, curator, tokenHash }
}

/** May this caller review submissions and change settings on this playlist? */
export function canManage(auth: Auth | null, playlist: Pick<Playlist, 'curatorId'>): boolean {
  if (!auth) return false
  if (auth.kind === 'admin') return true
  return playlist.curatorId !== null && playlist.curatorId === auth.curator.id
}

/** End the session or revoke the key this request was made with. */
export async function revokeCurrent(auth: Auth): Promise<void> {
  if (auth.kind === 'admin') return
  await revoke(auth.curator.id, auth.tokenHash)
}

async function revoke(curatorId: string, tokenHash: string): Promise<boolean> {
  const now = new Date().toISOString()
  if (!dbEnabled()) {
    const row = mem.tokens.get(tokenHash)
    if (!row || row.curator_id !== curatorId || row.revoked_at) return false
    row.revoked_at = now
    return true
  }
  const { data, error } = await db()
    .from('curator_tokens')
    .update({ revoked_at: now })
    .eq('token_hash', tokenHash)
    .eq('curator_id', curatorId)
    .is('revoked_at', null)
    .select('token_hash')
  if (error) throw new Error(`revoke: ${error.message}`)
  return (data ?? []).length > 0
}

// --- agent keys --------------------------------------------------------------

export async function createAgentKey(curatorId: string, label: string | null) {
  const token = newToken('agent')
  const row: TokenRow = {
    token_hash: hash(token),
    curator_id: curatorId,
    kind: 'agent',
    label,
    prefix: token.slice(0, 12),
    created_at: new Date().toISOString(),
    expires_at: null,
    revoked_at: null,
  }
  await insertToken(row)
  return { key: token, ...toKey(row) }
}

const toKey = (r: TokenRow): AgentKey => ({
  id: keyId(r.token_hash),
  label: r.label,
  prefix: r.prefix,
  createdAt: r.created_at,
  revokedAt: r.revoked_at,
})

export async function listAgentKeys(curatorId: string): Promise<AgentKey[]> {
  if (!dbEnabled()) {
    return [...mem.tokens.values()].filter((t) => t.curator_id === curatorId && t.kind === 'agent').map(toKey)
  }
  const { data, error } = await db()
    .from('curator_tokens')
    .select('*')
    .eq('curator_id', curatorId)
    .eq('kind', 'agent')
    .order('created_at', { ascending: false })
  if (error) throw new Error(`listAgentKeys: ${error.message}`)
  return (data as TokenRow[]).map(toKey)
}

/** Revoke one of the curator's agent keys by the id listAgentKeys returns. */
export async function revokeAgentKey(curatorId: string, id: string): Promise<boolean> {
  if (!/^key_[0-9a-f]{16}$/.test(id)) return false
  const prefix = id.slice(4)
  const keys = !dbEnabled()
    ? [...mem.tokens.values()].filter((t) => t.curator_id === curatorId && t.kind === 'agent')
    : (((
        await db()
          .from('curator_tokens')
          .select('token_hash')
          .eq('curator_id', curatorId)
          .eq('kind', 'agent')
          .like('token_hash', `${prefix}%`)
      ).data ?? []) as Pick<TokenRow, 'token_hash'>[])
  const match = keys.find((k) => k.token_hash.startsWith(prefix))
  return match ? revoke(curatorId, match.token_hash) : false
}

// --- responses ---------------------------------------------------------------

export function serializeCurator(c: Curator) {
  return { id: c.id, wallet: c.wallet, name: c.name, created_at: c.createdAt }
}

export function unauthorized(): Response {
  return error(401, 'curator_auth_required', 'Send Authorization: Bearer <token>: a session from wallet sign-in, or an agent key.', {
    hint: 'GET /api/v1/curator/auth/nonce, sign the SIWE message with your wallet, POST it to /api/v1/curator/auth/verify.',
  })
}

export function notYourPlaylist(playlistId: string): Response {
  return error(403, 'not_your_playlist', `You are not the curator of playlist "${playlistId}".`)
}

/** A signed-in curator (session or agent key), or a 401 to return. The admin token is not a curator. */
export async function requireCurator(req: NextRequest, opts: { session?: boolean } = {}) {
  const auth = await authenticate(req)
  if (!auth || auth.kind === 'admin') return { response: unauthorized() } as const
  if (opts.session && auth.kind !== 'session') {
    return {
      response: error(403, 'session_required', 'Agent keys cannot do this. Sign in with the curator wallet.'),
    } as const
  }
  return { auth } as const
}
