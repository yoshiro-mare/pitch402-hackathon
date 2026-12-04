'use client'

/**
 * The curator's side of Pitch402.
 *
 * Sign in with the wallet that gets paid, then work the review queue: accept a
 * track and Pitch402 adds it to your Spotify playlist, checks it is there and
 * releases the escrow to you; reject it and the artist is refunded onchain.
 *
 * Everything here calls the same /api/v1/curator endpoints a curator's own
 * agent would call with an agent key. The session token lives in this tab's
 * sessionStorage and nowhere else.
 */

import { useCallback, useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { createWalletClient, custom, type Hex } from 'viem'
import { baseSepolia } from 'viem/chains'
import { createSiweMessage } from 'viem/siwe'
import { connect, explain, injected, EXPLORER } from '../wallet'
import { ACCENT, BAD, BG, DIM, INK, LINE, LINE_2, MAX_W, MONO, MUTED, MUTED_2, OK, PANEL, PANEL_2, WARN } from '../theme'

type Tier = { id: string; label: string; from: number; to: number; price: string }
type CuratorPlaylist = {
  id: string
  name: string
  cycle: number
  cycle_ends_at: string
  status: string
  spots_remaining: number
  payout_wallet: string | null
  pricing: { tiers: Tier[]; termMultipliers: Record<string, number> }
  spotify: { connected: boolean; playlist_url: string | null; followers: number | null; connect_url: string }
}
type Trust = {
  label: string
  counts?: { reviews: number; decided: number; accepted: number; rejected: number; expired_without_decision: number; in_progress: number }
  acceptance_rate?: number | null
  median_response_hours?: number | null
  expired_share?: number | null
  refunded_usdc?: string
  note: string
  profile_url?: string
}
type Me = {
  curator: { id: string; wallet: string; name: string | null }
  playlists: CuratorPlaylist[]
  public_trust: Trust
}
type Submission = {
  submission_id: string
  playlist_id: string
  spot: number
  term: string
  status: string
  status_note: string
  deadline: string | null
  amount_paid: string
  track_uri: string
  track: { name: string; artists: string[]; url?: string } | null
  payer: string | null
  overdue?: boolean
  term_status: { status: string; ends_at: string | null; removed_early_at: string | null }
  escrow: { payout_on_accept: { curator: string; platform_fee: string; fee_bps: number }; close_tx_url: string | null }
}
type Key = { id: string; label: string | null; prefix: string; created_at: string; revoked_at: string | null }

const TOKEN_KEY = 'pitch402.curator.token'

async function api<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}`, ...init.headers },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`)
  return body as T
}

export default function CuratorPage() {
  const [token, setToken] = useState<string | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [queue, setQueue] = useState<Submission[]>([])
  const [keys, setKeys] = useState<Key[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null)
  const [newKey, setNewKey] = useState<string | null>(null)

  useEffect(() => {
    setToken(sessionStorage.getItem(TOKEN_KEY))
    const connected = new URLSearchParams(window.location.search).get('connected')
    if (connected) setNotice({ tone: 'ok', text: `Spotify connected for "${connected}".` })
  }, [])

  const load = useCallback(async (t: string) => {
    try {
      const [m, q, k] = await Promise.all([
        api<Me>(t, '/api/v1/curator/me'),
        api<{ submissions: Submission[] }>(t, '/api/v1/curator/submissions'),
        api<{ keys: Key[] }>(t, '/api/v1/curator/keys'),
      ])
      setMe(m)
      setQueue(q.submissions)
      setKeys(k.keys)
    } catch (err) {
      sessionStorage.removeItem(TOKEN_KEY)
      setToken(null)
      setNotice({ tone: 'bad', text: `Signed out: ${(err as Error).message}` })
    }
  }, [])

  useEffect(() => {
    if (token) void load(token)
  }, [token, load])

  async function run(label: string, fn: () => Promise<string | void>) {
    setBusy(label)
    setNotice(null)
    try {
      const text = await fn()
      if (text) setNotice({ tone: 'ok', text })
      if (token) await load(token)
    } catch (err) {
      setNotice({ tone: 'bad', text: explain(err) })
    } finally {
      setBusy(null)
    }
  }

  async function signIn() {
    await run('signin', async () => {
      const address = await connect()
      const nonce = await (await fetch('/api/v1/curator/auth/nonce')).json()
      const message = createSiweMessage({ ...nonce.message, address, issuedAt: new Date() })
      const wallet = createWalletClient({ account: address, chain: baseSepolia, transport: custom(injected()!) })
      const signature = await wallet.signMessage({ account: address, message })
      const res = await fetch('/api/v1/curator/auth/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ message, signature }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body?.error?.message ?? 'Sign-in failed')
      sessionStorage.setItem(TOKEN_KEY, body.token)
      setToken(body.token)
    })
  }

  async function signOut() {
    if (token) await fetch('/api/v1/curator/auth/session', { method: 'DELETE', headers: { authorization: `Bearer ${token}` } })
    sessionStorage.removeItem(TOKEN_KEY)
    setToken(null)
    setMe(null)
  }

  if (!token || !me) {
    return (
      <Shell>
        <h1 style={h1}>Curator</h1>
        <p style={{ color: MUTED_2, maxWidth: 620, lineHeight: 1.6 }}>
          Artists pay for a review of their track. The money waits in escrow on Base Sepolia. Accept it and Pitch402 adds the
          track to your Spotify playlist, checks it is there, and releases the payment to your wallet, less a 10% platform fee.
          Reject it and the artist gets everything back. Nothing is placed without your yes.
        </p>
        <button style={primary} disabled={busy !== null} onClick={signIn}>
          {busy === 'signin' ? 'Check your wallet…' : 'Sign in with wallet'}
        </button>
        <p style={{ color: DIM, fontSize: 13 }}>Signing is free. It proves you hold the wallet and sends no transaction.</p>
        {notice && <Notice {...notice} />}
      </Shell>
    )
  }

  const t = token
  const open = queue.filter((s) => s.status === 'pending_review' || s.status === 'accepted')
  const done = queue.filter((s) => !(s.status === 'pending_review' || s.status === 'accepted')).slice(0, 20)

  return (
    <Shell>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 16, flexWrap: 'wrap' }}>
        <h1 style={h1}>Curator</h1>
        <div style={{ fontFamily: MONO, fontSize: 13, color: MUTED }}>
          {me.curator.wallet.slice(0, 6)}…{me.curator.wallet.slice(-4)}{' '}
          <button style={link} onClick={signOut}>
            sign out
          </button>
        </div>
      </div>
      {notice && <Notice {...notice} />}

      <PublicRecord trust={me.public_trust} />

      <Section title={`Review queue · ${open.length} open`}>
        {open.length === 0 && <p style={{ color: MUTED }}>Nothing waiting for you.</p>}
        {open.map((s) => (
          <Row key={s.submission_id}>
            <div style={{ flex: 1, minWidth: 240 }}>
              <div style={{ fontWeight: 600 }}>
                {s.track ? `${s.track.name} — ${s.track.artists.join(', ')}` : s.track_uri}
              </div>
              <div style={meta}>
                {s.playlist_id} · spot {s.spot} · {s.term} · paid {s.amount_paid} USDC · you get{' '}
                {s.escrow.payout_on_accept.curator} USDC
              </div>
              <div style={{ ...meta, color: s.overdue ? BAD : WARN }}>
                {s.status === 'accepted' ? 'Accepted, waiting for verification. ' : ''}
                {s.overdue ? 'Deadline passed; will be refunded.' : `Decide by ${fmt(s.deadline)}`}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                style={primary}
                disabled={busy !== null || s.overdue}
                onClick={() =>
                  run(`accept-${s.submission_id}`, async () => {
                    const r = await api<{ status: string }>(t, `/api/v1/submissions/${s.submission_id}/accept`, { method: 'POST' })
                    return r.status === 'placed' ? 'Added to your playlist and paid out.' : 'Accepted. Verification pending.'
                  })
                }
              >
                {busy === `accept-${s.submission_id}` ? 'Adding…' : s.status === 'accepted' ? 'Retry' : 'Accept'}
              </button>
              {s.status === 'pending_review' && (
                <button
                  style={secondary}
                  disabled={busy !== null}
                  onClick={() => {
                    const reason = window.prompt('Reason for the artist (optional):') ?? null
                    void run(`reject-${s.submission_id}`, async () => {
                      await api(t, `/api/v1/submissions/${s.submission_id}/reject`, {
                        method: 'POST',
                        body: JSON.stringify({ reason }),
                      })
                      return 'Rejected. The artist was refunded.'
                    })
                  }}
                >
                  {busy === `reject-${s.submission_id}` ? 'Refunding…' : 'Reject'}
                </button>
              )}
            </div>
          </Row>
        ))}
        {done.length > 0 && (
          <details style={{ marginTop: 12 }}>
            <summary style={{ color: MUTED, cursor: 'pointer' }}>Recent decisions</summary>
            {done.map((s) => (
              <div key={s.submission_id} style={{ ...meta, padding: '6px 0' }}>
                {s.status} · {s.playlist_id} spot {s.spot} · {s.amount_paid} USDC · {s.term}
                {s.term_status.ends_at && ` · term ends ${fmt(s.term_status.ends_at)}`}
                {s.term_status.removed_early_at && (
                  <span style={{ color: BAD }}>
                    {' '}
                    · removed before its term ended ({fmt(s.term_status.removed_early_at)}). This counts against your
                    public record.
                  </span>
                )}
                {s.escrow.close_tx_url && (
                  <>
                    {' · '}
                    <a style={{ color: ACCENT }} href={s.escrow.close_tx_url} target="_blank" rel="noreferrer">
                      tx
                    </a>
                  </>
                )}
              </div>
            ))}
          </details>
        )}
      </Section>

      {me.playlists.map((p) => (
        <PlaylistCard key={p.id} playlist={p} token={t} busy={busy} run={run} />
      ))}

      <CreatePlaylist token={t} busy={busy} run={run} />

      <Section title="Agent keys">
        <p style={{ color: MUTED, marginTop: 0, fontSize: 14 }}>
          Give your own agent a key to read the queue, accept, reject and edit prices. It cannot move your payout wallet or
          mint more keys.
        </p>
        {newKey && (
          <div style={{ ...card, borderColor: OK }}>
            <div style={meta}>Copy it now. It is not shown again.</div>
            <code style={{ fontFamily: MONO, wordBreak: 'break-all', color: INK }}>{newKey}</code>
          </div>
        )}
        {keys.map((k) => (
          <Row key={k.id}>
            <div style={{ flex: 1, fontFamily: MONO, fontSize: 13 }}>
              {k.prefix}… {k.label ?? ''} <span style={{ color: DIM }}>{fmt(k.created_at)}</span>
            </div>
            {k.revoked_at ? (
              <span style={meta}>revoked</span>
            ) : (
              <button
                style={secondary}
                disabled={busy !== null}
                onClick={() => run(`revoke-${k.id}`, async () => void (await api(t, `/api/v1/curator/keys/${k.id}`, { method: 'DELETE' })))}
              >
                Revoke
              </button>
            )}
          </Row>
        ))}
        <button
          style={secondary}
          disabled={busy !== null}
          onClick={() =>
            run('newkey', async () => {
              const label = window.prompt('Label for this key (optional):') ?? undefined
              const r = await api<{ key: string }>(t, '/api/v1/curator/keys', { method: 'POST', body: JSON.stringify({ label }) })
              setNewKey(r.key)
            })
          }
        >
          New agent key
        </button>
      </Section>
    </Shell>
  )
}

function PlaylistCard({
  playlist: p,
  token,
  busy,
  run,
}: {
  playlist: CuratorPlaylist
  token: string
  busy: string | null
  run: (label: string, fn: () => Promise<string | void>) => Promise<void>
}) {
  const [tiers, setTiers] = useState<Record<string, string>>(() => Object.fromEntries(p.pricing.tiers.map((t) => [t.id, t.price])))
  const [mult, setMult] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(p.pricing.termMultipliers).map(([k, v]) => [k, String(v)])),
  )
  const [wallet, setWallet] = useState(p.payout_wallet ?? '')

  return (
    <Section title={p.name}>
      <div style={meta}>
        {p.id} · cycle {p.cycle} ends {fmt(p.cycle_ends_at)} · {p.spots_remaining} spots free ·{' '}
        <a style={{ color: ACCENT }} href={`/api/v1/playlists/${p.id}`} target="_blank" rel="noreferrer">
          public API
        </a>
      </div>

      <div style={{ ...card, marginTop: 12 }}>
        <div style={label}>Spotify</div>
        {p.spotify.connected ? (
          <div style={{ color: OK }}>
            Connected{' '}
            {p.spotify.playlist_url && (
              <a style={{ color: ACCENT }} href={p.spotify.playlist_url} target="_blank" rel="noreferrer">
                open playlist
              </a>
            )}
            {p.spotify.followers !== null && <span style={{ color: MUTED }}> · {p.spotify.followers} followers</span>}
          </div>
        ) : (
          <div style={{ color: WARN }}>Not connected. Accepted tracks cannot be added or verified until you connect.</div>
        )}
        <button
          style={{ ...secondary, marginTop: 8 }}
          disabled={busy !== null}
          onClick={() =>
            run(`spotify-${p.id}`, async () => {
              const r = await api<{ authorize_url: string }>(token, p.spotify.connect_url.replace(/^https?:\/\/[^/]+/, ''))
              window.location.href = r.authorize_url
            })
          }
        >
          {p.spotify.connected ? 'Reconnect Spotify' : 'Connect Spotify'}
        </button>
      </div>

      <div style={{ ...card, marginTop: 12 }}>
        <div style={label}>Prices (USDC per cycle)</div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {p.pricing.tiers.map((t) => (
            <Field key={t.id} label={`${t.label} · ${t.from === t.to ? `spot ${t.from}` : `spots ${t.from}–${t.to}`}`}>
              <input style={input} value={tiers[t.id]} onChange={(e) => setTiers({ ...tiers, [t.id]: e.target.value })} />
            </Field>
          ))}
        </div>
        <div style={{ ...label, marginTop: 12 }}>Term multipliers</div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {Object.keys(mult).map((term) => (
            <Field key={term} label={term}>
              <input
                style={input}
                value={mult[term]}
                disabled={term === 'cycle'}
                onChange={(e) => setMult({ ...mult, [term]: e.target.value })}
              />
            </Field>
          ))}
        </div>
        <div style={{ ...label, marginTop: 12 }}>Payout wallet</div>
        <input style={{ ...input, width: '100%', maxWidth: 460 }} value={wallet} onChange={(e) => setWallet(e.target.value)} />
        <div style={{ marginTop: 12 }}>
          <button
            style={primary}
            disabled={busy !== null}
            onClick={() =>
              run(`save-${p.id}`, async () => {
                const body: Record<string, unknown> = {
                  tiers,
                  term_multipliers: Object.fromEntries(Object.entries(mult).map(([k, v]) => [k, Number(v)])),
                }
                if (wallet && wallet !== p.payout_wallet) body.payout_wallet = wallet
                await api(token, `/api/v1/curator/playlists/${p.id}`, { method: 'PATCH', body: JSON.stringify(body) })
                return 'Saved. New prices apply to the next quote; paid submissions keep their price.'
              })
            }
          >
            {busy === `save-${p.id}` ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </Section>
  )
}

function CreatePlaylist({
  token,
  busy,
  run,
}: {
  token: string
  busy: string | null
  run: (label: string, fn: () => Promise<string | void>) => Promise<void>
}) {
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  return (
    <Section title="Open a new playlist">
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <Field label="id (used in URLs)">
          <input style={input} placeholder="late-night-indie" value={id} onChange={(e) => setId(e.target.value.toLowerCase())} />
        </Field>
        <Field label="name">
          <input style={{ ...input, width: 260 }} placeholder="Late Night Indie" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <button
          style={primary}
          disabled={busy !== null || !id || !name}
          onClick={() =>
            run('create', async () => {
              await api(token, '/api/v1/curator/playlists', { method: 'POST', body: JSON.stringify({ id, name }) })
              setId('')
              setName('')
              return `Opened "${name}". Connect Spotify next.`
            })
          }
        >
          Create
        </button>
      </div>
    </Section>
  )
}

// --- bits ----------------------------------------------------------------------

/** What artists and their agents see about this curator before paying. */
function PublicRecord({ trust }: { trust: Trust }) {
  const c = trust.counts
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`)
  return (
    <Section title={`Your public record · ${trust.label === 'new' ? 'New curator' : trust.label}`}>
      {c && (
        <div style={{ fontFamily: MONO, fontSize: 13, color: INK, lineHeight: 1.8 }}>
          {c.accepted} accepted · {c.rejected} rejected · {c.expired_without_decision} expired without a decision ·{' '}
          {c.in_progress} in progress
          <br />
          acceptance {pct(trust.acceptance_rate)} · median response{' '}
          {trust.median_response_hours === null || trust.median_response_hours === undefined ? '—' : `${trust.median_response_hours} h`} ·
          expired {pct(trust.expired_share)} · refunded {trust.refunded_usdc} USDC
        </div>
      )}
      <div style={{ color: MUTED, fontSize: 13, marginTop: 6 }}>
        {trust.note} Shown on your playlists and quotes, so artists see it before paying. Letting reviews expire
        counts against you.{' '}
        {trust.profile_url && (
          <a style={{ color: ACCENT }} href={trust.profile_url} target="_blank" rel="noreferrer">
            public profile API
          </a>
        )}
      </div>
    </Section>
  )
}

function fmt(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <main style={{ background: BG, color: INK, minHeight: '100vh', padding: '48px clamp(18px,3vw,40px)' }}>
      <div style={{ maxWidth: MAX_W, margin: '0 auto' }}>
        <a href="/" style={{ color: MUTED, fontFamily: MONO, fontSize: 13, textDecoration: 'none' }}>
          ← Pitch402
        </a>
        {children}
        <p style={{ color: DIM, fontSize: 12, marginTop: 48 }}>
          Base Sepolia testnet. Escrow contract on{' '}
          <a style={{ color: DIM }} href={EXPLORER} target="_blank" rel="noreferrer">
            Basescan
          </a>
          . Pitch402 never claims Spotify editorial playlists and never promises streams.
        </p>
      </div>
    </main>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={{ borderTop: `1px solid ${LINE}`, marginTop: 32, paddingTop: 20 }}>
      <h2 style={{ fontSize: 18, fontWeight: 600, margin: '0 0 12px' }}>{title}</h2>
      {children}
    </section>
  )
}

function Row({ children }: { children: ReactNode }) {
  return (
    <div style={{ ...card, display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>{children}</div>
  )
}

function Field({ label: text, children }: { label: string; children: ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ ...meta, fontSize: 12 }}>{text}</span>
      {children}
    </label>
  )
}

function Notice({ tone, text }: { tone: 'ok' | 'bad'; text: string }) {
  return <div style={{ ...card, borderColor: tone === 'ok' ? OK : BAD, color: tone === 'ok' ? OK : BAD, marginTop: 16 }}>{text}</div>
}

const h1: CSSProperties = { fontSize: 'clamp(32px,5vw,56px)', fontWeight: 800, margin: '24px 0 12px', letterSpacing: '-0.02em' }
const meta: CSSProperties = { color: MUTED, fontSize: 13, fontFamily: MONO }
const label: CSSProperties = { color: MUTED_2, fontSize: 13, marginBottom: 8, fontWeight: 600 }
const card: CSSProperties = { background: PANEL, border: `1px solid ${LINE}`, borderRadius: 8, padding: 14 }
const input: CSSProperties = {
  background: PANEL_2,
  border: `1px solid ${LINE_2}`,
  borderRadius: 6,
  color: INK,
  padding: '8px 10px',
  fontFamily: MONO,
  fontSize: 14,
  width: 110,
}
const primary: CSSProperties = {
  background: ACCENT,
  color: '#fff',
  border: 0,
  borderRadius: 6,
  padding: '10px 16px',
  fontWeight: 600,
  cursor: 'pointer',
}
const secondary: CSSProperties = { ...primary, background: 'transparent', color: INK, border: `1px solid ${LINE_2}` }
const link: CSSProperties = { background: 'none', border: 0, color: ACCENT, cursor: 'pointer', fontFamily: MONO, fontSize: 13 }
