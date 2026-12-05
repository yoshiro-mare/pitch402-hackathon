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

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import Image from 'next/image'
import { createWalletClient, custom, type Hex } from 'viem'
import { baseSepolia } from 'viem/chains'
import { createSiweMessage } from 'viem/siwe'
import { connect, explain, injected, EXPLORER } from '../wallet'
import { MAX_W } from '../theme'
import {
  ACCENT,
  Art,
  BAD,
  BG,
  Chip,
  DIM,
  Eyebrow,
  Field,
  INK,
  LINE,
  LINE_2,
  MONO,
  MUTED,
  MUTED_2,
  Notice,
  OK,
  Panel,
  Section,
  Stat,
  StatGrid,
  StatusPill,
  Title,
  UIStyles,
  WARN,
  fmtDate,
  inputStyle,
  shortAddr,
  tierColors,
  timeLeft,
  usd,
} from '../ui'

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
  track: { name: string; artists: string[]; url?: string; album_image?: string | null } | null
  payer: string | null
  overdue?: boolean
  term_status: { status: string; ends_at: string | null; removed_early_at: string | null }
  decided_at?: string | null
  added_at?: string
  escrow: { payout_on_accept: { curator: string; platform_fee: string; fee_bps: number }; close_tx_url: string | null; open_tx_url?: string | null }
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
  // The fee is read from the escrow contract by the API, never hard-coded here.
  const [feePct, setFeePct] = useState<string | null>(null)

  useEffect(() => {
    setToken(sessionStorage.getItem(TOKEN_KEY))
    const connected = new URLSearchParams(window.location.search).get('connected')
    if (connected) setNotice({ tone: 'ok', text: `Spotify connected for "${connected}".` })
    fetch('/.well-known/agent.json')
      .then((r) => r.json())
      .then((j) => {
        const bps = j?.curator_auth?.platform_fee_bps
        if (typeof bps === 'number') setFeePct(`${bps / 100}%`)
      })
      .catch(() => undefined)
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
        <Eyebrow dash>For curators · Base Sepolia</Eyebrow>
        <Title>
          Get paid
          <br />
          to listen
        </Title>
        <p style={{ margin: '26px 0 0', fontSize: 'clamp(16px,1.5vw,19px)', lineHeight: 1.5, color: MUTED_2, maxWidth: '34em' }}>
          Artists pay for a review of their track. Nothing is placed without your yes, and every decision is settled onchain.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 8, marginTop: 32, maxWidth: 900 }}>
          <HowStep n="01" title="Artist pays" body="USDC waits in escrow on Base Sepolia, not with us." />
          <HowStep n="02" title="You decide" body="Accept and Pitch402 adds the track to your Spotify playlist and checks it is there." />
          <HowStep
            n="03"
            title="Escrow settles"
            body={`Accepted: paid to your wallet${feePct ? `, less the ${feePct} platform fee` : ', less the platform fee'}. Rejected: the artist gets everything back.`}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginTop: 32 }}>
          <button className="ui-btn ui-btn--accent" style={{ padding: '16px 26px', fontSize: 15 }} disabled={busy !== null} onClick={signIn}>
            {busy === 'signin' ? 'Check your wallet…' : 'Sign in with wallet'}
          </button>
          <span style={{ font: `11px ${MONO}`, color: MUTED, lineHeight: 1.6, maxWidth: '36em' }}>
            Signing is free: it proves you hold the wallet and sends no transaction.
          </span>
        </div>
        {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
      </Shell>
    )
  }

  const t = token
  const open = queue.filter((s) => s.status === 'pending_review' || s.status === 'accepted')
  const done = queue.filter((s) => !(s.status === 'pending_review' || s.status === 'accepted')).slice(0, 20)
  // Net USDC released to the curator: each accepted review's own onchain split.
  const earned = queue
    .filter((s) => s.status === 'placed' || s.status === 'completed')
    .reduce((sum, s) => sum + Number(s.escrow.payout_on_accept.curator), 0)
  const tiers = me.playlists.flatMap((p) => p.pricing.tiers.map((tier) => ({ ...tier, playlist: p.id })))
  const tierOf = (s: Submission) => tiers.find((x) => x.playlist === s.playlist_id && s.spot >= x.from && s.spot <= x.to)

  return (
    <Shell
      account={
        <>
          <Chip>{shortAddr(me.curator.wallet)}</Chip>
          <button className="ui-btn ui-btn--ghost ui-btn--sm" onClick={signOut}>
            Sign out
          </button>
        </>
      }
    >
      <Eyebrow dash>Curator desk · {me.playlists.length} playlist{me.playlists.length === 1 ? '' : 's'}</Eyebrow>
      <Title>{open.length ? `${open.length} to review` : 'All caught up'}</Title>
      {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}

      <Section
        index="01"
        eyebrow="Your public record"
        title="What artists see"
        aside={
          <Chip bg={me.public_trust.label === 'new' ? undefined : OK} fg={me.public_trust.label === 'new' ? WARN : BG} border={me.public_trust.label === 'new' ? WARN : undefined}>
            {me.public_trust.label === 'new' ? 'New curator' : me.public_trust.label}
          </Chip>
        }
      >
        <PublicRecord trust={me.public_trust} earned={earned} />
      </Section>

      <Section index="02" eyebrow="Review queue" title={open.length ? `${open.length} waiting` : 'Nothing waiting'}>
        {open.length === 0 && <p style={{ color: MUTED, margin: 0 }}>New reviews appear here the moment an artist pays.</p>}
        <div style={{ display: 'grid', gap: 8 }}>
          {open.map((s) => (
            <QueueCard key={s.submission_id} s={s} tier={tierOf(s)} busy={busy} token={t} run={run} />
          ))}
        </div>
        {done.length > 0 && <RecentDecisions done={done} startOpen={open.length === 0} />}
      </Section>

      <Section index="03" eyebrow="Playlists" title="Your playlists">
        <div style={{ display: 'grid', gap: 12 }}>
          {me.playlists.map((p) => (
            <PlaylistCard key={p.id} playlist={p} token={t} busy={busy} run={run} />
          ))}
          <CreatePlaylist token={t} busy={busy} run={run} />
        </div>
      </Section>

      <Section index="04" eyebrow="Automation" title="Agent keys">
        <p style={{ color: MUTED_2, margin: '0 0 16px', maxWidth: '40em', lineHeight: 1.6 }}>
          Give your own agent a key to read the queue, accept, reject and edit prices. It cannot move your payout wallet or mint more keys.
        </p>
        {newKey && (
          <Notice tone="ok">
            <Eyebrow color={OK}>Copy it now · it is not shown again</Eyebrow>
            <code style={{ display: 'block', marginTop: 8, font: `13px ${MONO}`, wordBreak: 'break-all', color: INK }}>{newKey}</code>
          </Notice>
        )}
        <div style={{ display: 'grid', gap: 6, marginTop: newKey ? 12 : 0 }}>
          {keys.map((k) => (
            <div key={k.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', border: `1px solid ${LINE}`, borderRadius: 3, background: k.revoked_at ? 'transparent' : undefined }}>
              <code style={{ font: `13px ${MONO}`, color: k.revoked_at ? DIM : INK }}>{k.prefix}…</code>
              <span style={{ flex: 1, color: k.revoked_at ? DIM : MUTED_2, fontSize: 14 }}>{k.label ?? 'unlabelled'}</span>
              <span style={{ font: `11px ${MONO}`, color: DIM }}>{fmtDate(k.created_at)}</span>
              {k.revoked_at ? (
                <Chip>Revoked</Chip>
              ) : (
                <button
                  className="ui-btn ui-btn--danger ui-btn--sm"
                  disabled={busy !== null}
                  onClick={() => run(`revoke-${k.id}`, async () => void (await api(t, `/api/v1/curator/keys/${k.id}`, { method: 'DELETE' })))}
                >
                  Revoke
                </button>
              )}
            </div>
          ))}
        </div>
        <button
          className="ui-btn ui-btn--ghost"
          style={{ marginTop: 12 }}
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

type Run = (label: string, fn: () => Promise<string | void>) => Promise<void>

/** One paid review waiting for the curator: the song, the money, the clock, the two buttons. */
function QueueCard({ s, tier, busy, token, run }: { s: Submission; tier?: Tier; busy: string | null; token: string; run: Run }) {
  const left = timeLeft(s.deadline)
  const split = s.escrow.payout_on_accept
  const tc = tier ? tierColors(tier.id) : null
  return (
    <Panel hover style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
      <Art src={s.track?.album_image} size={72} />
      <div style={{ flex: '1 1 260px', minWidth: 0 }}>
        <div style={{ fontSize: 19, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.2 }}>
          {s.track ? (
            <a className="ui-link" style={{ textDecoration: 'none' }} href={s.track.url} target="_blank" rel="noreferrer">
              {s.track.name}
            </a>
          ) : (
            <code style={{ font: `14px ${MONO}` }}>{s.track_uri}</code>
          )}
        </div>
        {s.track && <div style={{ color: MUTED_2, marginTop: 3 }}>{s.track.artists.join(', ')}</div>}
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 12 }}>
          <Chip bg={tc?.bg} fg={tc?.fg}>Spot {s.spot}</Chip>
          {tier && <Chip>{tier.label}</Chip>}
          <Chip>{s.term}</Chip>
          <Chip>{s.playlist_id}</Chip>
          {s.status === 'accepted' && <StatusPill status="accepted" />}
        </div>
      </div>
      <div style={{ flex: '0 0 auto', textAlign: 'right' }}>
        <Eyebrow style={{ justifyContent: 'flex-end' }}>You get</Eyebrow>
        <div style={{ font: `26px ${MONO}`, letterSpacing: '-0.03em', marginTop: 6 }}>{usd(split.curator)}</div>
        <div style={{ font: `11px ${MONO}`, color: MUTED, marginTop: 4 }}>
          of {usd(s.amount_paid)} USDC · {split.fee_bps / 100}% fee
        </div>
        <div style={{ font: `11px ${MONO}`, color: s.overdue || !left ? BAD : WARN, marginTop: 6 }}>
          {s.overdue || !left ? 'Deadline passed · refunding' : `⏱ ${left}`}
        </div>
      </div>
      <div style={{ display: 'flex', gap: 8, flex: '0 0 auto' }}>
        <button
          className="ui-btn ui-btn--accent"
          disabled={busy !== null || s.overdue}
          onClick={() =>
            run(`accept-${s.submission_id}`, async () => {
              const r = await api<{ status: string }>(token, `/api/v1/submissions/${s.submission_id}/accept`, { method: 'POST' })
              return r.status === 'placed' ? 'Added to your playlist and paid out.' : 'Accepted. Verification pending.'
            })
          }
        >
          {busy === `accept-${s.submission_id}` ? 'Adding…' : s.status === 'accepted' ? 'Retry' : 'Accept'}
        </button>
        {s.status === 'pending_review' && (
          <button
            className="ui-btn ui-btn--danger"
            disabled={busy !== null}
            onClick={() => {
              const reason = window.prompt('Reason for the artist (optional):') ?? null
              void run(`reject-${s.submission_id}`, async () => {
                await api(token, `/api/v1/submissions/${s.submission_id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) })
                return 'Rejected. The artist was refunded.'
              })
            }}
          >
            {busy === `reject-${s.submission_id}` ? 'Refunding…' : 'Reject'}
          </button>
        )}
      </div>
    </Panel>
  )
}

/** The last 20 closed reviews, one line each, with the onchain proof. */
function RecentDecisions({ done, startOpen }: { done: Submission[]; startOpen: boolean }) {
  return (
    <details open={startOpen} style={{ marginTop: 20 }}>
      <summary style={{ cursor: 'pointer', font: `11px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>
        Recent decisions · {done.length}
      </summary>
      <div style={{ marginTop: 12, border: `1px solid ${LINE}`, borderRadius: 3 }}>
        {done.map((s, i) => (
          <div
            key={s.submission_id}
            style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', padding: '12px 16px', borderTop: i ? `1px solid ${LINE}` : 'none' }}
          >
            <Art src={s.track?.album_image} size={36} />
            <div style={{ flex: '1 1 220px', minWidth: 0 }}>
              <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.track?.name ?? s.track_uri}</div>
              <div style={{ font: `11px ${MONO}`, color: MUTED, marginTop: 2 }}>
                {s.playlist_id} · spot {s.spot} · {s.term} · {usd(s.amount_paid)} USDC
              </div>
              {s.term_status.removed_early_at && (
                <div style={{ font: `11px ${MONO}`, color: BAD, marginTop: 4 }}>
                  Removed before its term ended ({fmtDate(s.term_status.removed_early_at)}) · shown on the submission
                </div>
              )}
            </div>
            <StatusPill status={s.status} />
            {s.escrow.close_tx_url ? (
              <a className="ui-link" style={{ font: `11px ${MONO}` }} href={s.escrow.close_tx_url} target="_blank" rel="noreferrer">
                tx ↗
              </a>
            ) : (
              <span style={{ font: `11px ${MONO}`, color: DIM }}>—</span>
            )}
          </div>
        ))}
      </div>
    </details>
  )
}

function PlaylistCard({ playlist: p, token, busy, run }: { playlist: CuratorPlaylist; token: string; busy: string | null; run: Run }) {
  const [tiers, setTiers] = useState<Record<string, string>>(() => Object.fromEntries(p.pricing.tiers.map((t) => [t.id, t.price])))
  const [mult, setMult] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(p.pricing.termMultipliers).map(([k, v]) => [k, String(v)])),
  )
  const [wallet, setWallet] = useState(p.payout_wallet ?? '')

  return (
    <Panel>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 24, fontWeight: 800, letterSpacing: '-0.035em' }}>{p.name}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
            <Chip>{p.id}</Chip>
            <Chip>Cycle {p.cycle} · ends {fmtDate(p.cycle_ends_at)}</Chip>
            <Chip>{p.spots_remaining} spots free</Chip>
            <a className="ui-link" style={{ font: `11px ${MONO}`, alignSelf: 'center', marginLeft: 4 }} href={`/api/v1/playlists/${p.id}`} target="_blank" rel="noreferrer">
              public API ↗
            </a>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {p.spotify.connected ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, font: `10px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: OK }}>
              <span style={{ width: 7, height: 7, borderRadius: 7, background: OK }} />
              Spotify connected{p.spotify.followers !== null ? ` · ${p.spotify.followers} followers` : ''}
            </span>
          ) : (
            <span style={{ font: `10px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: WARN }}>Spotify not connected</span>
          )}
          {p.spotify.playlist_url && (
            <a className="ui-btn ui-btn--ghost ui-btn--sm" href={p.spotify.playlist_url} target="_blank" rel="noreferrer">
              Open playlist ↗
            </a>
          )}
          <button
            className={`ui-btn ui-btn--sm ${p.spotify.connected ? 'ui-btn--ghost' : 'ui-btn--accent'}`}
            disabled={busy !== null}
            onClick={() =>
              run(`spotify-${p.id}`, async () => {
                const r = await api<{ authorize_url: string }>(token, p.spotify.connect_url.replace(/^https?:\/\/[^/]+/, ''))
                window.location.href = r.authorize_url
              })
            }
          >
            {p.spotify.connected ? 'Reconnect' : 'Connect Spotify'}
          </button>
        </div>
      </div>
      {!p.spotify.connected && (
        <Notice tone="warn">Accepted tracks cannot be added or verified until you connect Spotify.</Notice>
      )}

      <div style={{ borderTop: `1px solid ${LINE}`, marginTop: 20, paddingTop: 18 }}>
        <Eyebrow>Prices · USDC per cycle</Eyebrow>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 8, marginTop: 12 }}>
          {p.pricing.tiers.map((t) => {
            const c = tierColors(t.id)
            return (
              <div key={t.id} style={{ border: `1px solid ${LINE_2}`, borderRadius: 3, overflow: 'hidden' }}>
                <div style={{ background: c.bg, color: c.fg, padding: '8px 12px', display: 'flex', justifyContent: 'space-between', gap: 8, font: `10px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                  <span style={{ fontWeight: 700 }}>{t.label}</span>
                  <span>{t.from === t.to ? `spot ${t.from}` : `${t.from}–${t.to}`}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', background: BG }}>
                  <input
                    className="ui-input"
                    aria-label={`${t.label} price in USDC`}
                    style={{ ...inputStyle, border: 'none', padding: 0, fontSize: 22, background: 'transparent' }}
                    value={tiers[t.id]}
                    onChange={(e) => setTiers({ ...tiers, [t.id]: e.target.value })}
                  />
                  <span style={{ font: `11px ${MONO}`, color: MUTED }}>USDC</span>
                </div>
              </div>
            )
          })}
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 12, marginTop: 18 }}>
          {Object.keys(mult).map((term) => (
            <Field key={term} label={`${term} multiplier`}>
              <input
                className="ui-input"
                style={{ ...inputStyle, color: term === 'cycle' ? DIM : INK }}
                value={mult[term]}
                disabled={term === 'cycle'}
                onChange={(e) => setMult({ ...mult, [term]: e.target.value })}
              />
            </Field>
          ))}
        </div>

        <Field label="Payout wallet · where accepted reviews pay" style={{ marginTop: 18, maxWidth: 520 }}>
          <input className="ui-input" style={inputStyle} value={wallet} onChange={(e) => setWallet(e.target.value)} />
        </Field>

        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginTop: 18 }}>
          <button
            className="ui-btn ui-btn--light"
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
            {busy === `save-${p.id}` ? 'Saving…' : 'Save changes'}
          </button>
          <span style={{ font: `11px ${MONO}`, color: MUTED }}>New prices apply to the next quote. Paid spots keep their price.</span>
        </div>
      </div>
    </Panel>
  )
}

function CreatePlaylist({ token, busy, run }: { token: string; busy: string | null; run: Run }) {
  const [id, setId] = useState('')
  const [name, setName] = useState('')
  return (
    <Panel style={{ borderStyle: 'dashed', borderColor: LINE_2, background: 'transparent' }}>
      <Eyebrow>Open a new playlist</Eyebrow>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12, alignItems: 'end', marginTop: 14 }}>
        <Field label="id · used in URLs">
          <input className="ui-input" style={inputStyle} placeholder="late-night-indie" value={id} onChange={(e) => setId(e.target.value.toLowerCase())} />
        </Field>
        <Field label="Name">
          <input className="ui-input" style={{ ...inputStyle, fontFamily: 'inherit' }} placeholder="Late Night Indie" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <button
          className="ui-btn ui-btn--accent"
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
          Create playlist
        </button>
      </div>
    </Panel>
  )
}

// --- bits ----------------------------------------------------------------------

/** What artists and their agents see about this curator before paying. */
function PublicRecord({ trust, earned }: { trust: Trust; earned: number }) {
  const c = trust.counts
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`)
  return (
    <>
      {c && (
        <StatGrid>
          <Stat label="In review" value={c.in_progress} tone={c.in_progress ? 'warn' : undefined} />
          <Stat label="Accepted" value={c.accepted} />
          <Stat label="Rejected" value={c.rejected} />
          <Stat label="Expired" value={c.expired_without_decision} tone={c.expired_without_decision ? 'bad' : undefined} />
          <Stat label="Earned · net" value={usd(earned)} unit="USDC" tone="ok" />
          <Stat label="Refunded" value={usd(trust.refunded_usdc ?? 0)} unit="USDC" />
        </StatGrid>
      )}
      <div style={{ display: 'flex', gap: 'clamp(16px,3vw,36px)', flexWrap: 'wrap', marginTop: 16, font: `11px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase', color: MUTED }}>
        <span>
          Acceptance <span style={{ color: INK }}>{pct(trust.acceptance_rate)}</span>
        </span>
        <span>
          Median response{' '}
          <span style={{ color: INK }}>{trust.median_response_hours === null || trust.median_response_hours === undefined ? '—' : `${trust.median_response_hours} h`}</span>
        </span>
        <span>
          Expired share <span style={{ color: INK }}>{pct(trust.expired_share)}</span>
        </span>
      </div>
      <p style={{ color: MUTED_2, fontSize: 14, lineHeight: 1.6, margin: '14px 0 0', maxWidth: '52em' }}>
        {trust.note} Artists see this on your playlists and quotes before they pay. Letting reviews expire counts against you.{' '}
        {trust.profile_url && (
          <a className="ui-link" href={trust.profile_url} target="_blank" rel="noreferrer">
            Public profile ↗
          </a>
        )}
      </p>
    </>
  )
}

function HowStep({ n, title, body }: { n: string; title: string; body: string }) {
  return (
    <Panel>
      <Eyebrow color={ACCENT}>{n}</Eyebrow>
      <div style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-0.03em', marginTop: 12 }}>{title}</div>
      <p style={{ color: MUTED_2, margin: '8px 0 0', lineHeight: 1.55, fontSize: 14 }}>{body}</p>
    </Panel>
  )
}

/** The landing's header and footer around the desk, so it reads as the same site. */
function Shell({ children, account }: { children: ReactNode; account?: ReactNode }) {
  return (
    <main style={{ background: BG, color: INK, minHeight: '100vh' }}>
      <UIStyles />
      <div style={{ maxWidth: MAX_W, margin: '0 auto', padding: '0 clamp(18px,3vw,40px)' }}>
        <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, padding: '26px 0', flexWrap: 'wrap' }}>
          <a href="/" style={{ display: 'flex', alignItems: 'center', gap: 11, color: INK, textDecoration: 'none' }}>
            <Image src="/pitch402-mark.png" alt="Pitch402" width={28} height={28} style={{ objectFit: 'contain', filter: 'invert(1)' }} />
            <span style={{ fontWeight: 800, fontSize: 16, letterSpacing: '-0.03em' }}>PITCH402</span>
            <span style={{ font: `11px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: MUTED, marginLeft: 6 }}>/ curator</span>
          </a>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>{account}</div>
        </header>
        <div style={{ paddingTop: 'clamp(20px,4vw,48px)' }}>{children}</div>
        <footer style={{ borderTop: `1px solid ${LINE}`, marginTop: 'clamp(48px,7vw,96px)', padding: '26px 0 46px', display: 'flex', flexWrap: 'wrap', gap: 18, justifyContent: 'space-between', font: `11px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase', color: DIM }}>
          <span>Base Sepolia testnet · never editorial playlists · never promised streams</span>
          <a className="ui-link" style={{ color: DIM }} href={EXPLORER} target="_blank" rel="noreferrer">
            Escrow on Basescan ↗
          </a>
        </footer>
      </div>
    </main>
  )
}
