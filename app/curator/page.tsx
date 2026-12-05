'use client'

/**
 * The curator's side of Pitch402.
 *
 * Sign in with the wallet that gets paid, then work the review queue. Every
 * review ends in a decision, and the curator is paid the same for either one:
 * accept with a short note and Pitch402 adds the track to your Spotify
 * playlist; decline with real feedback and a fit rating. Passing without
 * reviewing, or letting the deadline go by, refunds the artist in full.
 *
 * Everything here calls the same /api/v1/curator endpoints a curator's own
 * agent would call with an agent key. The session token lives in this tab's
 * sessionStorage and nowhere else.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import Image from 'next/image'
import { createWalletClient, custom } from 'viem'
import { baseSepolia } from 'viem/chains'
import { createSiweMessage } from 'viem/siwe'
import { AI_POLICIES, FEEDBACK_RULES, KEPT_AFTER_DAYS, REVIEW_WINDOW_HOURS } from '@/config/pitch402.config'
import { connect, explain, injected, EXPLORER } from '../wallet'
import { MAX_W } from '../theme'
import {
  ACCENT,
  Art,
  BAD,
  BG,
  Chip,
  ComplaintPill,
  DIM,
  Eyebrow,
  Field,
  INK,
  LEGACY_STATUSES,
  LINE,
  LINE_2,
  ListingFacts,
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
  pct,
  shortAddr,
  timeLeft,
  usd,
  wordCount,
  type CuratorTrust,
  type Listing,
} from '../ui'

type CuratorPlaylist = Listing & {
  id: string
  name: string
  cycle: number
  cycle_ends_at: string
  status: string
  slots_remaining?: number
  spots_remaining: number
  payout_wallet: string | null
  /** USDC, or ETH / WETH swapped through Uniswap at payout. Absent on servers before v4. */
  payout_token?: string
  pricing: { review_price: string; currency: string; note: string }
  genres: string[]
  ai_policy: { policy: string; note: string }
  spotify: { connected: boolean; playlist_url: string | null; followers: number | null; connect_url: string }
}

/**
 * The record artists see. /curator/me serves the compact public block; the
 * nested feedback/kept/money blocks appear on the full profile and are read
 * when present.
 */
type Trust = CuratorTrust & {
  feedback?: { rated: number; average_usefulness: number | null }
  kept?: { kept: number; removed_within_days: number; still_watching: number; kept_share: number | null; after_days: number }
  money?: { reviewed: string; paid_to_curator: string; released?: string; refunded: string; held_in_escrow: string }
}

type Me = {
  curator: { id: string; wallet: string; name: string | null }
  playlists: CuratorPlaylist[]
  public_trust: Trust
}

type Split = { curator: string; platform_fee: string; fee_bps: number }

type Submission = {
  submission_id: string
  playlist_id: string
  slot?: number
  spot: number
  status: string
  status_note: string
  status_reason?: string | null
  deadline: string | null
  amount_paid: string
  track_uri: string
  track: { name: string; artists: string[]; url?: string; album_image?: string | null } | null
  payer: string | null
  ai_usage?: string
  overdue?: boolean
  decision: {
    accepted: boolean
    feedback: string
    fit_rating: number | null
    artist_rating: number | null
  } | null
  term_status:
    | { model: 'kept_check'; status: 'not_added' | 'watching' | 'kept' | 'removed'; removed_at: string | null; kept_after_days: number }
    | { model: 'v2_paid_term'; status: string; removed_early_at: string | null }
  decided_at?: string | null
  added_at?: string
  spotify: { status: string; playlist_url: string | null; error: string | null; retry: unknown }
  complaint?: {
    reason: string
    reason_label: string
    details: string | null
    filed_at: string
    status: 'open' | 'upheld' | 'dismissed'
    resolved_at: string | null
    resolution_note: string | null
    refund_tx_url: string | null
  } | null
  escrow: { payout_on_decision?: Split; payout_on_accept?: Split; close_tx_url: string | null; open_tx_url?: string | null }
}
type Queue = { count: number; pending: number; removed_from_playlist: number; submissions: Submission[] }
type Key = { id: string; label: string | null; prefix: string; created_at: string; revoked_at: string | null }

const TOKEN_KEY = 'pitch402.curator.token'
const PAID = new Set(['accepted', 'declined', 'placed', 'completed'])

const splitOf = (s: Submission): Split | undefined => s.escrow.payout_on_decision ?? s.escrow.payout_on_accept

async function api<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}`, ...init.headers },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const code: string | undefined = body?.error?.code
    throw new Error(body?.error?.message ?? (code && FALLBACK_ERROR[code]) ?? `HTTP ${res.status}`)
  }
  return body as T
}

/** Only used when the API sends a code without a message. The API's own words win. */
const FALLBACK_ERROR: Record<string, string> = {
  duplicate_feedback: 'This feedback is nearly identical to one you already gave. Write it for this track.',
}

export default function CuratorPage() {
  const [token, setToken] = useState<string | null>(null)
  const [me, setMe] = useState<Me | null>(null)
  const [queue, setQueue] = useState<Queue | null>(null)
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
        api<Queue>(t, '/api/v1/curator/submissions'),
        api<{ keys: Key[] }>(t, '/api/v1/curator/keys'),
      ])
      setMe(m)
      setQueue(q)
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
          Artists pay for a review of their track. You are paid for an honest decision, yes or no. Nothing goes on your playlist without
          your yes, and every decision is settled onchain.
        </p>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 8, marginTop: 32, maxWidth: 900 }}>
          <HowStep n="01" title="Artist pays" body="One flat review price you set. The USDC waits in escrow on Base Sepolia, not with us." />
          <HowStep
            n="02"
            title="You decide"
            body={`Accept with a short note and Pitch402 adds the track to your Spotify playlist. Or decline with at least ${FEEDBACK_RULES.declineMinWords} words of feedback and a fit rating.`}
          />
          <HowStep
            n="03"
            title="Paid either way"
            body={`Accept or decline, the escrow pays your wallet${feePct ? `, less the ${feePct} platform fee` : ', less the platform fee'}. Pass, or no decision in ${REVIEW_WINDOW_HOURS} hours, and the artist gets everything back.`}
          />
        </div>
        <Panel style={{ marginTop: 32, maxWidth: 900 }}>
          <Eyebrow color={ACCENT}>Set up in four steps · about two minutes</Eyebrow>
          <ol style={{ margin: '14px 0 0', paddingLeft: 20, display: 'grid', gap: 8, color: MUTED_2, lineHeight: 1.55, fontSize: 15 }}>
            <li><b style={{ color: INK }}>Sign in with your wallet.</b> It is where every decision pays.</li>
            <li><b style={{ color: INK }}>Open a playlist on Pitch402.</b> A name and a short id.</li>
            <li><b style={{ color: INK }}>Connect Spotify.</b> No API key: you sign in to Spotify and approve Pitch402 to add the tracks you accept to your own playlist. Use one you already run, or let us create one.</li>
            <li><b style={{ color: INK }}>Set your price, genres and AI policy.</b> Optional: give your own agent a key to work the queue.</li>
          </ol>
        </Panel>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', marginTop: 24 }}>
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
  const all = queue?.submissions ?? []
  const open = all.filter((s) => s.status === 'pending_review')
  // Accepted, but the Spotify write failed: retrying is free and the curator's job.
  const retry = all.filter((s) => s.status === 'accepted' && s.spotify.status === 'failed')
  const done = all.filter((s) => s.status !== 'pending_review').slice(0, 20)
  // Net USDC paid to the curator: each decided review's own onchain split.
  const earned = all.filter((s) => PAID.has(s.status)).reduce((sum, s) => sum + Number(splitOf(s)?.curator ?? 0), 0)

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
      {me.public_trust.complaints?.suspended && (
        <Notice tone="bad">
          <b>Selling is paused: {me.public_trust.complaints.suspend_at ?? 3} upheld complaints in 90 days.</b> Artists cannot buy new reviews on
          your playlists until the count drops. Reviews already paid for can still be decided.
        </Notice>
      )}
      {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}

      <SetupGuide me={me} keys={keys} token={t} busy={busy} run={run} />

      <Section
        index="01"
        eyebrow="Your public record"
        title="What artists see"
        aside={
          <Chip bg={me.public_trust.label === 'established' ? OK : undefined} fg={me.public_trust.label === 'established' ? BG : WARN} border={me.public_trust.label === 'established' ? undefined : WARN}>
            {me.public_trust.label === 'new' ? 'New curator' : me.public_trust.label}
          </Chip>
        }
      >
        <PublicRecord trust={me.public_trust} earned={earned} />
      </Section>

      <Section index="02" eyebrow="Review queue" title={open.length ? `${open.length} waiting` : 'Nothing waiting'}>
        <p style={{ color: MUTED_2, margin: '0 0 16px', maxWidth: '46em', lineHeight: 1.6 }}>
          You are paid the same for a yes or a no. What makes it count is the reason: a note of at least {FEEDBACK_RULES.acceptMinWords} words
          to accept, at least {FEEDBACK_RULES.declineMinWords} words and a fit rating to decline. If a track is not for you to judge, pass and the
          artist is refunded.
        </p>
        {open.length === 0 && <p style={{ color: MUTED, margin: 0 }}>New reviews appear here the moment an artist pays.</p>}
        <div style={{ display: 'grid', gap: 8 }}>
          {open.map((s) => (
            <QueueCard key={s.submission_id} s={s} busy={busy} token={t} run={run} />
          ))}
          {retry.map((s) => (
            <RetryCard key={s.submission_id} s={s} busy={busy} token={t} run={run} />
          ))}
        </div>
        {queue && queue.removed_from_playlist > 0 && (
          <Notice tone="warn">
            {queue.removed_from_playlist} accepted track{queue.removed_from_playlist === 1 ? ' was' : 's were'} later found missing from your
            playlist. That shows on your public record as the kept share.
          </Notice>
        )}
        {done.length > 0 && <RecentDecisions done={done} startOpen={open.length === 0} />}
      </Section>

      <div id="playlists" />
      <Section index="03" eyebrow="Playlists" title="Your playlists">
        <div style={{ display: 'grid', gap: 12 }}>
          {me.playlists.map((p) => (
            <PlaylistCard key={p.id} playlist={p} token={t} busy={busy} run={run} />
          ))}
          <CreatePlaylist token={t} busy={busy} run={run} />
        </div>
      </Section>

      <div id="keys" />
      <Section index="04" eyebrow="Automation" title="Agent keys">
        <p style={{ color: MUTED_2, margin: '0 0 16px', maxWidth: '40em', lineHeight: 1.6 }}>
          Give your own agent a key to read the queue, accept, decline or pass, and edit your listing. It cannot move your payout wallet or
          mint more keys.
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

/** The song, the money and the clock: the top of every queue card. */
function TrackHead({ s, extra }: { s: Submission; extra?: ReactNode }) {
  return (
    <div style={{ display: 'flex', gap: 18, alignItems: 'center', flexWrap: 'wrap' }}>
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
          <Chip>Slot {s.slot ?? s.spot}</Chip>
          <Chip>{s.playlist_id}</Chip>
          {s.ai_usage && <Chip>AI use: {s.ai_usage === 'not_stated' ? 'not stated' : s.ai_usage}</Chip>}
        </div>
      </div>
      {extra}
    </div>
  )
}

function FitSelect({ value, onChange, optional }: { value: string; onChange: (v: string) => void; optional?: boolean }) {
  return (
    <Field label={`Fit rating${optional ? ' · optional' : ''}`} style={{ maxWidth: 220 }}>
      <select className="ui-input" style={inputStyle} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{optional ? 'No rating' : 'Pick 1–5'}</option>
        {Array.from({ length: FEEDBACK_RULES.fitMax - FEEDBACK_RULES.fitMin + 1 }, (_, i) => FEEDBACK_RULES.fitMin + i).map((n) => (
          <option key={n} value={n}>
            {n} {n === FEEDBACK_RULES.fitMin ? '· not a fit' : n === FEEDBACK_RULES.fitMax ? '· perfect fit' : ''}
          </option>
        ))}
      </select>
    </Field>
  )
}

/**
 * One paid review waiting for a decision. Accept and decline pay the curator
 * the same; each needs its own reason. Passing refunds the artist.
 */
function QueueCard({ s, busy, token, run }: { s: Submission; busy: string | null; token: string; run: Run }) {
  const [mode, setMode] = useState<'accept' | 'decline' | null>(null)
  const [text, setText] = useState('')
  const [fit, setFit] = useState('')
  // Errors from accept/decline show here, next to the text they are about
  // (e.g. duplicate_feedback), not only at the top of the page.
  const [formErr, setFormErr] = useState<string | null>(null)
  const left = timeLeft(s.deadline)
  const split = splitOf(s)
  const words = wordCount(text)
  const min = mode === 'decline' ? FEEDBACK_RULES.declineMinWords : FEEDBACK_RULES.acceptMinWords
  const tooLong = text.length > FEEDBACK_RULES.maxChars
  const ready = mode !== null && words >= min && !tooLong && (mode === 'accept' || fit !== '')
  const closed = s.overdue || !left

  function submit() {
    if (!mode) return
    const id = s.submission_id
    const fitRating = fit === '' ? undefined : Number(fit)
    setFormErr(null)
    void run(`${mode}-${id}`, async () => {
      try {
        if (mode === 'accept') {
          const r = await api<{ status: string; spotify?: { status: string } }>(token, `/api/v1/submissions/${id}/accept`, {
            method: 'POST',
            body: JSON.stringify({ note: text, fit_rating: fitRating }),
          })
          return r.spotify?.status === 'placed'
            ? 'Accepted and paid. The track is on your playlist.'
            : 'Accepted and paid. The Spotify write did not go through; retry it below, free.'
        }
        await api(token, `/api/v1/submissions/${id}/reject`, { method: 'POST', body: JSON.stringify({ feedback: text, fit_rating: fitRating }) })
        return 'Declined and paid. The artist gets your feedback.'
      } catch (err) {
        // Shown inline under the form; the text stays so it can be rewritten.
        setFormErr(explain(err))
      }
    })
  }

  return (
    <Panel hover>
      <TrackHead
        s={s}
        extra={
          <div style={{ flex: '0 0 auto', textAlign: 'right' }}>
            <Eyebrow style={{ justifyContent: 'flex-end' }}>You get, either way</Eyebrow>
            <div style={{ font: `26px ${MONO}`, letterSpacing: '-0.03em', marginTop: 6 }}>{split ? usd(split.curator) : usd(s.amount_paid)}</div>
            <div style={{ font: `11px ${MONO}`, color: MUTED, marginTop: 4 }}>
              of {usd(s.amount_paid)} USDC{split ? ` · ${split.fee_bps / 100}% fee` : ''}
            </div>
            <div style={{ font: `11px ${MONO}`, color: closed ? BAD : WARN, marginTop: 6 }}>{closed ? 'Deadline passed · refunding' : `⏱ ${left}`}</div>
          </div>
        }
      />

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 16 }}>
        <button
          className={`ui-btn ${mode === 'accept' ? 'ui-btn--accent' : 'ui-btn--ghost'}`}
          disabled={busy !== null || closed}
          aria-pressed={mode === 'accept'}
          onClick={() => setMode(mode === 'accept' ? null : 'accept')}
        >
          Accept
        </button>
        <button
          className={`ui-btn ${mode === 'decline' ? 'ui-btn--light' : 'ui-btn--ghost'}`}
          disabled={busy !== null || closed}
          aria-pressed={mode === 'decline'}
          onClick={() => setMode(mode === 'decline' ? null : 'decline')}
        >
          Decline with feedback
        </button>
        <button
          className="ui-btn ui-btn--danger"
          disabled={busy !== null || closed}
          onClick={() => {
            if (!window.confirm('Pass without reviewing? The artist is refunded in full and you are not paid.')) return
            const reason = window.prompt('Reason for the artist (optional):') || undefined
            void run(`cancel-${s.submission_id}`, async () => {
              await api(token, `/api/v1/submissions/${s.submission_id}/cancel`, { method: 'POST', body: JSON.stringify({ reason }) })
              return 'Passed. The artist was refunded in full.'
            })
          }}
        >
          {busy === `cancel-${s.submission_id}` ? 'Refunding…' : 'Pass (refund artist)'}
        </button>
      </div>

      {mode && (
        <div style={{ marginTop: 16, borderTop: `1px solid ${LINE}`, paddingTop: 16, display: 'grid', gap: 12 }}>
          <Field label={mode === 'accept' ? `Note to the artist · at least ${FEEDBACK_RULES.acceptMinWords} words` : `Feedback the artist can use · at least ${FEEDBACK_RULES.declineMinWords} words`}>
            <textarea
              className="ui-input"
              rows={mode === 'accept' ? 3 : 6}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setFormErr(null)
              }}
              placeholder={
                mode === 'accept'
                  ? 'What made it a yes.'
                  : 'What works, what does not, and what would make it a fit: production, arrangement, mix, the playlist’s sound.'
              }
              style={{ ...inputStyle, height: 'auto', padding: '10px 12px', fontFamily: 'inherit', lineHeight: 1.5, resize: 'vertical' }}
            />
          </Field>
          <div style={{ font: `11px ${MONO}`, color: words >= min && !tooLong ? OK : MUTED }}>
            {words} / {min} words{tooLong ? ` · over ${FEEDBACK_RULES.maxChars} characters` : ''}
          </div>
          <FitSelect value={fit} onChange={setFit} optional={mode === 'accept'} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
            <button className={`ui-btn ${mode === 'accept' ? 'ui-btn--accent' : 'ui-btn--light'}`} disabled={busy !== null || !ready} onClick={submit}>
              {busy === `${mode}-${s.submission_id}`
                ? mode === 'accept'
                  ? 'Adding…'
                  : 'Sending…'
                : mode === 'accept'
                  ? 'Accept, add to my playlist and get paid'
                  : 'Decline and get paid'}
            </button>
            <span style={{ font: `11px ${MONO}`, color: MUTED, lineHeight: 1.6, maxWidth: '40em' }}>
              The text is hashed into the payout transaction, so it cannot be edited later. The artist can rate how useful it was.
            </span>
          </div>
          {formErr && <Notice tone="bad">{formErr}</Notice>}
        </div>
      )}
    </Panel>
  )
}

/** Accepted and paid, but Spotify refused the write. Accepting again retries it at no cost. */
function RetryCard({ s, busy, token, run }: { s: Submission; busy: string | null; token: string; run: Run }) {
  return (
    <Panel hover style={{ borderColor: `color-mix(in oklch, ${WARN} 40%, ${LINE})` }}>
      <TrackHead s={s} extra={<StatusPill status={s.status} />} />
      <Notice tone="warn">
        Accepted and paid, but the track is not on your playlist yet{s.spotify.error ? `: ${s.spotify.error}` : '.'} Retrying is free.
      </Notice>
      <button
        className="ui-btn ui-btn--accent"
        style={{ marginTop: 12 }}
        disabled={busy !== null}
        onClick={() =>
          run(`retry-${s.submission_id}`, async () => {
            await api(token, `/api/v1/submissions/${s.submission_id}/accept`, {
              method: 'POST',
              body: JSON.stringify({ note: s.decision?.feedback, fit_rating: s.decision?.fit_rating ?? undefined }),
            })
            return 'Retried the Spotify write.'
          })
        }
      >
        {busy === `retry-${s.submission_id}` ? 'Adding…' : 'Retry adding to Spotify'}
      </button>
    </Panel>
  )
}

const KEPT_LABEL: Record<string, { text: string; color: string }> = {
  not_added: { text: 'not on the playlist yet', color: WARN },
  watching: { text: 'on the playlist · watching', color: MUTED_2 },
  kept: { text: `kept ${KEPT_AFTER_DAYS}+ days`, color: OK },
  removed: { text: `removed within ${KEPT_AFTER_DAYS} days`, color: BAD },
}

/** The last 20 closed reviews: decision, feedback, ratings, kept status, onchain proof. */
function RecentDecisions({ done, startOpen }: { done: Submission[]; startOpen: boolean }) {
  return (
    <details open={startOpen} style={{ marginTop: 20 }}>
      <summary style={{ cursor: 'pointer', font: `11px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>
        Recent decisions · {done.length}
      </summary>
      <div style={{ marginTop: 12, border: `1px solid ${LINE}`, borderRadius: 3 }}>
        {done.map((s, i) => {
          const kept = s.term_status.model === 'kept_check' ? KEPT_LABEL[s.term_status.status] : null
          const v2Removed = s.term_status.model === 'v2_paid_term' ? s.term_status.removed_early_at : null
          return (
            <div key={s.submission_id} style={{ padding: '12px 16px', borderTop: i ? `1px solid ${LINE}` : 'none' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                <Art src={s.track?.album_image} size={36} />
                <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                  <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.track?.name ?? s.track_uri}</div>
                  <div style={{ font: `11px ${MONO}`, color: MUTED, marginTop: 2 }}>
                    {s.playlist_id} · slot {s.slot ?? s.spot} · {usd(s.amount_paid)} USDC · {fmtDate(s.decided_at ?? null)}
                    {LEGACY_STATUSES.has(s.status) ? ' · history, earlier model' : ''}
                  </div>
                </div>
                <StatusPill status={s.status} />
                {s.complaint && <ComplaintPill status={s.complaint.status} />}
                {s.escrow.close_tx_url ? (
                  <a className="ui-link" style={{ font: `11px ${MONO}` }} href={s.escrow.close_tx_url} target="_blank" rel="noreferrer">
                    tx ↗
                  </a>
                ) : (
                  <span style={{ font: `11px ${MONO}`, color: DIM }}>—</span>
                )}
              </div>
              {(s.decision || kept || v2Removed || s.status_reason || s.complaint) && (
                <div style={{ marginLeft: 50, marginTop: 8, display: 'grid', gap: 6 }}>
                  {s.decision && (
                    <div style={{ fontSize: 14, lineHeight: 1.5, color: MUTED_2, whiteSpace: 'pre-wrap' }}>
                      <span style={{ font: `10px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: MUTED }}>
                        {s.decision.accepted ? 'Note' : 'Feedback'} ·{' '}
                      </span>
                      {s.decision.feedback}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', font: `11px ${MONO}`, color: MUTED }}>
                    {s.decision && <span>Fit {s.decision.fit_rating === null ? '—' : `${s.decision.fit_rating}/5`}</span>}
                    {s.decision && <span>Artist rated {s.decision.artist_rating === null ? 'not yet' : `${s.decision.artist_rating}/5`}</span>}
                    {kept && <span style={{ color: kept.color }}>{kept.text}</span>}
                    {v2Removed && <span style={{ color: BAD }}>v2: removed before its paid term ended ({fmtDate(v2Removed)})</span>}
                    {!s.decision && s.status_reason && <span>{s.status_reason}</span>}
                  </div>
                  {s.complaint && (
                    <div style={{ font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>
                      Artist reported: <span style={{ color: MUTED_2 }}>{s.complaint.reason_label}</span>
                      {s.complaint.details ? ` · “${s.complaint.details}”` : ''}
                      {s.complaint.resolution_note ? ` · Ruling: ${s.complaint.resolution_note}` : ''}
                      {s.complaint.status === 'upheld' && s.complaint.refund_tx_url && (
                        <>
                          {' · '}
                          <a className="ui-link" href={s.complaint.refund_tx_url} target="_blank" rel="noreferrer">
                            refund tx ↗
                          </a>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </details>
  )
}

const AI_POLICY_TEXT: Record<string, string> = {
  open: 'Open: any track; stating AI use is optional',
  disclosed: 'Disclosed: any track, AI use must be stated',
  no_generated: 'No generated: AI-assisted is fine, fully AI-made is not',
  no_ai: 'No AI: human-made tracks only',
}

const PAYOUT_TOKEN_TEXT: Record<string, string> = {
  USDC: 'USDC (no swap)',
  ETH: 'ETH, swapped on Uniswap',
  WETH: 'WETH, swapped on Uniswap',
}

function PlaylistCard({ playlist: p, token, busy, run }: { playlist: CuratorPlaylist; token: string; busy: string | null; run: Run }) {
  const [price, setPrice] = useState(p.pricing.review_price)
  const [genres, setGenres] = useState(p.genres.join(', '))
  const [policy, setPolicy] = useState(p.ai_policy.policy)
  const [wallet, setWallet] = useState(p.payout_wallet ?? '')
  const [payoutToken, setPayoutToken] = useState(p.payout_token ?? 'USDC')

  return (
    <Panel>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 24, fontWeight: 800, letterSpacing: '-0.035em' }}>{p.name}</div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
            <Chip>{p.id}</Chip>
            <Chip>Cycle {p.cycle} · ends {fmtDate(p.cycle_ends_at)}</Chip>
            <Chip>{p.slots_remaining ?? p.spots_remaining} review slots left</Chip>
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
      {!p.spotify.connected && <Notice tone="warn">Accepted tracks cannot be added to your playlist until you connect Spotify. Connecting also proves you own it.</Notice>}

      <div style={{ marginTop: 16 }}>
        <Eyebrow>What artists see</Eyebrow>
        <div style={{ marginTop: 10 }}>
          <ListingFacts listing={p} />
        </div>
      </div>

      <div style={{ borderTop: `1px solid ${LINE}`, marginTop: 20, paddingTop: 18 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
          <Field label="Review price · USDC">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, border: `1px solid ${LINE_2}`, borderRadius: 2, padding: '0 12px', background: BG }}>
              <input
                className="ui-input"
                aria-label="Review price in USDC"
                inputMode="decimal"
                style={{ ...inputStyle, border: 'none', padding: 0, fontSize: 22, background: 'transparent' }}
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
              <span style={{ font: `11px ${MONO}`, color: MUTED }}>USDC</span>
            </div>
          </Field>
          <Field label="Genres · comma-separated, up to 5">
            <input className="ui-input" style={{ ...inputStyle, fontFamily: 'inherit' }} placeholder="indie pop, lo-fi" value={genres} onChange={(e) => setGenres(e.target.value)} />
          </Field>
          <Field label="AI-made music">
            <select className="ui-input" style={inputStyle} value={policy} onChange={(e) => setPolicy(e.target.value)}>
              {AI_POLICIES.map((a) => (
                <option key={a} value={a}>
                  {AI_POLICY_TEXT[a] ?? a}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12, marginTop: 18 }}>
          <Field label="Payout wallet · where every decision pays" style={{ gridColumn: 'span 2', minWidth: 0 }}>
            <input className="ui-input" style={inputStyle} value={wallet} onChange={(e) => setWallet(e.target.value)} />
          </Field>
          <Field label="Get paid in">
            <select className="ui-input" style={inputStyle} value={payoutToken} onChange={(e) => setPayoutToken(e.target.value)}>
              {Object.entries(PAYOUT_TOKEN_TEXT).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {payoutToken !== 'USDC' ? (
          <div style={{ font: `11px ${MONO}`, color: MUTED, marginTop: 8, maxWidth: 640, lineHeight: 1.6 }}>
            Your share is swapped from USDC to {payoutToken} on Uniswap when you decide, at no less than the quoted price minus 2%. If the swap
            can&rsquo;t meet that, you&rsquo;re paid in USDC instead. The 10% fee and artist refunds stay in USDC. Testnet prices.
          </div>
        ) : null}

        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', marginTop: 18 }}>
          <button
            className="ui-btn ui-btn--light"
            disabled={busy !== null}
            onClick={() =>
              run(`save-${p.id}`, async () => {
                const body: Record<string, unknown> = {
                  review_price: price.trim(),
                  genres: genres
                    .split(',')
                    .map((g) => g.trim())
                    .filter(Boolean),
                  ai_policy: policy,
                }
                if (wallet && wallet !== p.payout_wallet) body.payout_wallet = wallet
                if (payoutToken !== (p.payout_token ?? 'USDC')) body.payout_token = payoutToken
                await api(token, `/api/v1/curator/playlists/${p.id}`, { method: 'PATCH', body: JSON.stringify(body) })
                return 'Saved. A new price applies to the next quote; paid reviews keep their price.'
              })
            }
          >
            {busy === `save-${p.id}` ? 'Saving…' : 'Save changes'}
          </button>
          <span style={{ font: `11px ${MONO}`, color: MUTED }}>One price for every review. A new price applies to the next quote; paid reviews keep theirs.</span>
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

/** A Spotify playlist link, URI or bare id, reduced to the id. Null if it is none of those. */
function spotifyPlaylistId(input: string): string | null {
  const v = input.trim()
  if (!v) return null
  const m = v.match(/playlist[/:]([A-Za-z0-9]{22})/) ?? v.match(/^([A-Za-z0-9]{22})$/)
  return m ? m[1] : null
}

/**
 * The setup checklist at the top of the desk. Each step reads its state from
 * the API, so it ticks itself off; the one step that needs a click elsewhere
 * (Spotify) has its button here, because without it no accepted track can be
 * added and ownership is never proven.
 */
function SetupGuide({ me, keys, token, busy, run }: { me: Me; keys: Key[]; token: string; busy: string | null; run: Run }) {
  const [link, setLink] = useState('')
  const pls = me.playlists
  const target = pls.find((p) => !p.spotify.connected) ?? null
  const hasPlaylist = pls.length > 0
  const spotifyDone = hasPlaylist && !target
  const listingDone = hasPlaylist && pls.every((p) => p.genres.length > 0)
  const keyDone = keys.some((k) => !k.revoked_at)
  const required = [true, hasPlaylist, spotifyDone, listingDone]
  const doneCount = required.filter(Boolean).length
  const attachId = spotifyPlaylistId(link)
  const linkBad = link.trim() !== '' && !attachId

  const row = (n: string, done: boolean, title: string, body: ReactNode, action?: ReactNode, optional?: boolean) => (
    <div style={{ display: 'grid', gridTemplateColumns: '28px 1fr', gap: 14, padding: '16px 0', borderTop: `1px solid ${LINE}` }}>
      <span
        aria-label={done ? 'done' : 'to do'}
        style={{ width: 24, height: 24, borderRadius: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', font: `11px ${MONO}`, background: done ? OK : 'transparent', color: done ? BG : optional ? DIM : WARN, border: done ? 'none' : `1px solid ${optional ? LINE_2 : WARN}` }}
      >
        {done ? '✓' : n}
      </span>
      <div>
        <div style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.02em', color: done ? MUTED_2 : INK }}>
          {title}
          {optional && <span style={{ font: `10px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: DIM, marginLeft: 10 }}>optional</span>}
        </div>
        <div style={{ color: MUTED, fontSize: 14, lineHeight: 1.55, marginTop: 4 }}>{body}</div>
        {action && <div style={{ marginTop: 12 }}>{action}</div>}
      </div>
    </div>
  )

  return (
    <Panel style={{ marginTop: 24, borderColor: doneCount < 4 ? WARN : LINE }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 6 }}>
        <Eyebrow color={doneCount < 4 ? WARN : OK}>Setup guide · {doneCount} of 4 done</Eyebrow>
        {doneCount === 4 && <span style={{ font: `11px ${MONO}`, color: OK }}>Ready: artists can pitch you, and accepted tracks go straight to Spotify.</span>}
      </div>
      {row('1', true, 'Sign in with your wallet', <>Signed in as {shortAddr(me.curator.wallet)}. Decisions pay this wallet unless you set another payout wallet.</>)}
      {row(
        '2',
        hasPlaylist,
        'Open a playlist on Pitch402',
        hasPlaylist ? <>{pls.map((p) => p.name).join(', ')}.</> : <>Give it a name and a short id. Artists find you by it.</>,
        hasPlaylist ? undefined : (
          <a className="ui-btn ui-btn--accent ui-btn--sm" href="#playlists">
            Open a playlist ↓
          </a>
        ),
      )}
      {row(
        '3',
        spotifyDone,
        'Connect your Spotify',
        spotifyDone ? (
          <>Connected. When you accept a track, Pitch402 adds it to your playlist for you.</>
        ) : (
          <>
            No API key or developer account needed. You sign in to Spotify once and approve Pitch402 to add the tracks <i>you accept</i> to
            your own playlist; it never touches your other playlists. Connecting also proves you own the playlist, which artists see as
            &ldquo;owner proven&rdquo;.
            <br />
            <span style={{ color: DIM }}>
              While Pitch402 is on testnet, Spotify lets only approved accounts connect: if Spotify refuses, send us the email of your Spotify
              account.
            </span>
          </>
        ),
        hasPlaylist && target ? (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <Field label={`For "${target.name}" · your Spotify playlist link, or leave empty to create one`} style={{ flex: '1 1 340px' }}>
              <input
                className="ui-input"
                style={{ ...inputStyle, borderColor: linkBad ? WARN : undefined }}
                placeholder="https://open.spotify.com/playlist/…"
                value={link}
                onChange={(e) => setLink(e.target.value)}
              />
            </Field>
            <button
              className="ui-btn ui-btn--accent"
              disabled={busy !== null || linkBad}
              onClick={() =>
                run(`spotify-${target.id}`, async () => {
                  const path = target.spotify.connect_url.replace(/^https?:\/\/[^/]+/, '')
                  const url = attachId ? `${path}${path.includes('?') ? '&' : '?'}spotify_playlist_id=${attachId}` : path
                  const r = await api<{ authorize_url: string }>(token, url)
                  window.location.href = r.authorize_url
                })
              }
            >
              {busy === `spotify-${target.id}` ? 'Opening Spotify…' : attachId ? 'Connect this playlist' : 'Connect Spotify'}
            </button>
            {linkBad && <span style={{ font: `11px ${MONO}`, color: WARN, width: '100%' }}>That is not a Spotify playlist link.</span>}
          </div>
        ) : undefined,
      )}
      {row(
        '4',
        listingDone,
        'Set your price, genres and AI policy',
        <>One flat price per review (default 2 USDC), up to 5 genres, and whether you take AI-made music. Artists filter on these.</>,
        listingDone ? undefined : (
          <a className="ui-btn ui-btn--ghost ui-btn--sm" href="#playlists">
            Edit your listing ↓
          </a>
        ),
      )}
      {row(
        '5',
        keyDone,
        'Hand the queue to your own agent',
        <>A Pitch402 agent key lets your agent read the queue and accept, decline or pass. It cannot move your payout wallet.</>,
        keyDone ? undefined : (
          <a className="ui-btn ui-btn--ghost ui-btn--sm" href="#keys">
            Create an agent key ↓
          </a>
        ),
        true,
      )}
    </Panel>
  )
}

/** What artists and their agents see about this curator before paying. */
function PublicRecord({ trust, earned }: { trust: Trust; earned: number }) {
  const c = trust.counts
  const usefulness = trust.average_feedback_usefulness ?? trust.feedback?.average_usefulness ?? null
  const rated = trust.feedback_rated ?? trust.feedback?.rated
  const keptShare = trust.kept_share ?? trust.kept?.kept_share ?? null
  const refunded = trust.refunded_usdc ?? trust.money?.refunded ?? 0
  const complaints = trust.complaints
  return (
    <>
      {c && (
        <StatGrid>
          <Stat label="In review" value={c.in_progress} tone={c.in_progress ? 'warn' : undefined} />
          <Stat label="Accepted" value={c.accepted} />
          <Stat label="Declined" value={c.rejected} />
          <Stat label="Passed" value={c.cancelled_by_curator ?? 0} />
          <Stat label="Expired" value={c.expired_without_decision} tone={c.expired_without_decision ? 'bad' : undefined} />
          <Stat label="Paid to you · net" value={usd(earned)} unit="USDC" tone="ok" />
          <Stat label="Refunded" value={usd(refunded)} unit="USDC" />
          {complaints && (
            <Stat label="Complaints upheld" value={complaints.upheld} unit={`of ${complaints.filed} filed`} tone={complaints.upheld ? 'bad' : undefined} />
          )}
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
        <span>
          Feedback usefulness <span style={{ color: INK }}>{usefulness === null ? '—' : `${usefulness}/5`}</span>
          {rated !== undefined && ` · ${rated} rated`}
        </span>
        <span>
          Kept {KEPT_AFTER_DAYS}+ days <span style={{ color: INK }}>{pct(keptShare)}</span>
        </span>
        {complaints && (
          <span>
            Complaints <span style={{ color: INK }}>{complaints.filed} filed · {complaints.upheld} upheld</span>
            {complaints.open ? ` · ${complaints.open} open` : ''}
          </span>
        )}
        {complaints?.upheld_last_90_days !== undefined && (
          <span>
            Upheld in 90 days{' '}
            <span style={{ color: complaints.upheld_last_90_days ? BAD : INK }}>
              {complaints.upheld_last_90_days}
              {complaints.suspend_at ? ` / ${complaints.suspend_at} pauses selling` : ''}
            </span>
          </span>
        )}
      </div>
      <p style={{ color: MUTED_2, fontSize: 14, lineHeight: 1.6, margin: '14px 0 0', maxWidth: '52em' }}>
        {trust.note} Artists see this on your playlists and quotes before they pay. Letting reviews expire counts against you; so does
        removing tracks you accepted within {KEPT_AFTER_DAYS} days. Rates and averages stay hidden until there is enough history to mean
        something.{' '}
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
