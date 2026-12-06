'use client'

/**
 * What the artist sees after paying: the song, the money, and where the review
 * is, as four steps that each link to their proof. Once the curator decides,
 * the decision itself: their note or feedback, the fit rating, and the hash
 * that ties the text to the payout onchain. For an accepted track, whether the
 * curator kept it.
 *
 * While the curator has not decided, it re-reads the submission every 15
 * seconds, so a decision or a refund shows up without a reload.
 */
import { useEffect, useState } from 'react'
import { createWalletClient, custom, type Hex } from 'viem'
import { baseSepolia } from 'viem/chains'
import { EXPLORER, explain, injected } from './wallet'
import {
  Art,
  BAD,
  BG,
  Chip,
  DIM,
  Eyebrow,
  INK,
  KV,
  LEGACY_STATUSES,
  LINE,
  LINE_2,
  MONO,
  MUTED,
  MUTED_2,
  Notice,
  OK,
  Panel,
  StatusPill,
  UIStyles,
  WARN,
  fmtDate,
  timeLeft,
  usd,
} from './ui'

type Decision = {
  accepted: boolean
  feedback: string
  fit_rating: number | null
  feedback_hash: string
  hash_preimage: string
  verify_hash: string
  artist_rating: number | null
  artist_rated_at: string | null
  rate: { method: string; url: string; who: string; message: string } | null
  /** null once a complaint is filed, outside the window, or before a decision */
  complain?: Complain | null
}

type Complain = {
  method: string
  url: string
  who: string
  reasons: { id: string; label: string }[]
  /** "Pitch402: I report the review on submission {id}: <reason>." */
  message: string
  window_ends_at: string | null
  not_valid: string
  what_happens?: string
}

export type Complaint = {
  reason: string
  reason_label: string
  details: string | null
  filed_at: string
  status: 'open' | 'upheld' | 'dismissed'
  resolved_at: string | null
  resolution_note: string | null
  refund_tx_url: string | null
}

type KeptCheck = {
  model: 'kept_check'
  status: 'not_added' | 'watching' | 'kept' | 'removed'
  added_at: string | null
  watched_until: string | null
  kept_after_days: number
  last_checked_at: string | null
  on_playlist_at_last_check: boolean | null
  removed_at: string | null
  note: string
}

type V2Term = { model: 'v2_paid_term'; status: string; note: string; removed_early_at?: string | null }

export type ReceiptData = {
  submission_id?: string
  receipt_url: string
  status: string
  status_note: string
  status_reason?: string | null
  deadline: string | null
  decided_at?: string | null
  decision?: Decision | null
  complaint?: Complaint | null
  slot?: number
  spot: number
  term?: string
  term_status?: KeptCheck | V2Term
  ai_usage?: string
  amount_paid: string
  currency: string
  track_uri: string
  track: { name: string; artist: string; album_image: string | null; url: string } | null
  payer?: string | null
  payment: {
    network_name: string
    settled: boolean
    transaction?: string | null
    /** paid with ETH: the Uniswap swap into USDC that came first, checked onchain */
    funding?: { paid_with: string; amount_in: string; usdc_out_atomic: string; swap_tx: string; swap_tx_url: string | null } | null
  }
  escrow: {
    open_tx_url: string | null
    close_tx_url: string | null
    payout_on_decision?: { curator: string; platform_fee: string; fee_bps: number }
    /** v2 name */
    payout_on_accept?: { curator: string; platform_fee: string; fee_bps: number }
    /** v4: how the curator was paid, USDC or a token swapped through Uniswap */
    payout?: { token_chosen: string; status: 'usdc' | 'swapped' | 'fell_back'; paid_in: string; amount_out_atomic: string | null } | null
  }
  spotify: { status: string; position?: number | null; playlist_url?: string | null; placed_at?: string | null; error?: string | null; retry?: unknown }
}

type StepState = 'done' | 'now' | 'todo' | 'failed'

const PAID_TO_CURATOR = new Set(['accepted', 'declined', 'placed', 'completed'])
const REFUNDED = new Set(['cancelled', 'expired', 'rejected'])

/**
 * Keep polling while the review is open, while an accepted track is still
 * being added, or while a complaint waits for a ruling.
 */
function isLive(r: ReceiptData): boolean {
  return (
    r.status === 'pending_review' ||
    (r.status === 'accepted' && r.spotify.status !== 'placed' && r.spotify.status !== 'failed') ||
    r.complaint?.status === 'open'
  )
}

/**
 * personal_sign from the paying wallet, then POST. Rating and reporting both
 * work this way, so neither needs a login.
 */
async function signAndPost(wallet: Hex, message: string, url: string, body: Record<string, unknown>): Promise<void> {
  const provider = injected()
  if (!provider) throw new Error('No browser wallet found.')
  const client = createWalletClient({ account: wallet, chain: baseSepolia, transport: custom(provider) })
  const signature = await client.signMessage({ account: wallet, message })
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, signature }),
  })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(out?.error?.message ?? `HTTP ${res.status}`)
}

function isPayerOf(r: ReceiptData, wallet: Hex | null): wallet is Hex {
  return wallet !== null && !!r.payer && wallet.toLowerCase() === r.payer.toLowerCase()
}

export default function ReceiptCard({ initial, tx, wallet }: { initial: ReceiptData; tx: string | null; wallet?: Hex | null }) {
  const [r, setR] = useState(initial)
  const [, tick] = useState(0)

  useEffect(() => setR(initial), [initial])

  const live = isLive(r)
  useEffect(() => {
    if (!live) return
    const id = setInterval(async () => {
      tick((n) => n + 1)
      try {
        const fresh = await fetch(r.receipt_url).then((res) => (res.ok ? res.json() : null))
        if (fresh) setR(fresh)
      } catch {
        // Keep showing the last good answer.
      }
    }, 15_000)
    return () => clearInterval(id)
  }, [live, r.receipt_url])

  const settledTx = tx ?? r.payment.transaction ?? null
  const paidOut = PAID_TO_CURATOR.has(r.status)
  const refunded = REFUNDED.has(r.status)
  const accepted = r.status === 'accepted' || r.status === 'placed' || r.status === 'completed'
  const legacy = LEGACY_STATUSES.has(r.status)
  const left = timeLeft(r.deadline)
  const split = r.escrow.payout_on_decision ?? r.escrow.payout_on_accept
  const slot = r.slot ?? r.spot

  const decisionTitle: Record<string, string> = {
    accepted: 'Curator accepted · paid for the review',
    declined: 'Curator declined with feedback · paid for the review',
    cancelled: 'Curator passed without reviewing',
    expired: 'No decision in time',
    placed: 'Curator accepted (v2)',
    completed: 'Curator accepted (v2)',
    rejected: 'Curator declined (v2)',
  }

  const onSpotify = r.spotify.status === 'placed'
  const funded = r.payment.funding ?? null
  const steps: { title: string; detail: string; state: StepState; href?: string | null }[] = [
    ...(funded
      ? [
          {
            title: `Paid with ${funded.paid_with}`,
            detail: `${Number(funded.amount_in).toPrecision(2)} ${funded.paid_with}, swapped on Uniswap into ${usd(Number(funded.usdc_out_atomic) / 1e6)} USDC (testnet price)`,
            state: 'done' as StepState,
            href: funded.swap_tx_url,
          },
        ]
      : []),
    {
      title: funded ? 'USDC payment signed' : 'Paid',
      detail: r.payment.settled || settledTx ? `${usd(r.amount_paid)} ${r.currency} on ${r.payment.network_name}` : 'Settling onchain…',
      state: r.payment.settled || settledTx ? 'done' : 'now',
      href: settledTx ? `${EXPLORER}/tx/${settledTx}` : null,
    },
    {
      title: 'Held in escrow',
      detail: r.escrow.open_tx_url ? 'Locked in the PitchEscrow contract' : 'Opening the escrow…',
      state: r.escrow.open_tx_url ? 'done' : 'now',
      href: r.escrow.open_tx_url,
    },
    {
      title: decisionTitle[r.status] ?? 'Curator reviewing',
      detail: paidOut
        ? split
          ? `Decided ${fmtDate(r.decided_at ?? null)} · ${usd(split.curator)} to the curator, ${usd(split.platform_fee)} fee${payoutNote(r.escrow.payout)}`
          : `Decided ${fmtDate(r.decided_at ?? null)}`
        : refunded
          ? `Refunded in full${r.status_reason ? ` · ${r.status_reason}` : ''}`
          : left
            ? `Accept or decline by ${fmtDate(r.deadline)} · ${left}`
            : 'Deadline passed · refunding',
      state: paidOut ? 'done' : refunded ? 'failed' : 'now',
      href: paidOut || refunded ? r.escrow.close_tx_url : null,
    },
    {
      title: accepted
        ? onSpotify
          ? "On the curator's playlist"
          : r.spotify.status === 'failed'
            ? 'Spotify write failed'
            : 'Adding to the playlist'
        : r.status === 'declined'
          ? 'Not added · feedback below'
          : refunded
            ? 'Money back in your wallet'
            : 'If accepted, added to the playlist',
      detail: accepted
        ? onSpotify
          ? `Added ${fmtDate(r.spotify.placed_at ?? null)} to the curator's own playlist`
          : r.spotify.status === 'failed'
            ? 'The decision stands. The curator can retry the write at no cost to you.'
            : 'Happens right after the accept'
        : r.status === 'declined'
          ? 'You paid for a decision with feedback, and got one'
          : refunded
            ? 'Sent back to the wallet that paid'
            : 'Accepted tracks go on the curator’s own Spotify playlist',
      state: accepted ? (onSpotify ? 'done' : r.spotify.status === 'failed' ? 'failed' : 'now') : r.status === 'declined' ? 'done' : refunded ? 'done' : 'todo',
      href: accepted && onSpotify ? r.spotify.playlist_url : null,
    },
  ]

  return (
    <Panel style={{ marginTop: 16, borderColor: paidOut ? `color-mix(in oklch, ${OK} 40%, ${LINE})` : LINE_2 }}>
      <UIStyles />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow dash>Receipt · review slot {slot}</Eyebrow>
        <StatusPill status={r.status} />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap', marginTop: 18 }}>
        <Art src={r.track?.album_image} size={76} />
        <div style={{ flex: '1 1 240px', minWidth: 0 }}>
          <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: '-0.03em', lineHeight: 1.15 }}>{r.track?.name ?? r.track_uri}</div>
          {r.track && <div style={{ color: MUTED_2, marginTop: 3 }}>{r.track.artist}</div>}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
            <Chip>Slot {slot}</Chip>
            <Chip>{r.payment.network_name}</Chip>
            {r.ai_usage && r.ai_usage !== 'not_stated' && <Chip>AI use: {r.ai_usage}</Chip>}
            {legacy && <Chip fg={WARN} border={WARN}>History · {r.status === 'legacy' ? 'v1' : 'v2'} model</Chip>}
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <Eyebrow style={{ justifyContent: 'flex-end' }}>Paid</Eyebrow>
          <div style={{ font: `30px ${MONO}`, letterSpacing: '-0.03em', marginTop: 6 }}>{usd(r.amount_paid)}</div>
          <div style={{ font: `11px ${MONO}`, color: MUTED, marginTop: 4 }}>
            {r.currency} · {paidOut ? 'paid for the review' : refunded ? 'refunded in full' : 'held until a decision'}
            {funded && (
              <>
                <br />
                paid as {Number(funded.amount_in).toPrecision(2)} {funded.paid_with} via Uniswap
              </>
            )}
          </div>
        </div>
      </div>

      <ol style={{ listStyle: 'none', margin: '22px 0 0', padding: 0, borderTop: `1px solid ${LINE}` }}>
        {steps.map((s, i) => (
          <Step key={i} n={i + 1} {...s} last={i === steps.length - 1} />
        ))}
      </ol>

      {legacy && (
        <p style={{ margin: '10px 0 0', font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>
          History: this review was sold under the {r.status === 'legacy' ? 'v1' : 'v2'} model. {r.status_note}
        </p>
      )}

      {r.decision && <DecisionBlock decision={r.decision} />}

      {r.term_status?.model === 'kept_check' && <KeptBlock k={r.term_status} />}

      {r.decision && <RateFeedback r={r} wallet={wallet ?? null} onRated={setR} />}

      {r.complaint ? <ComplaintStatus c={r.complaint} /> : r.decision?.complain && <ReportReview r={r} wallet={wallet ?? null} onFiled={setR} />}

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 16, font: `11px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase' }}>
        <a className="ui-link" href={r.receipt_url} target="_blank" rel="noreferrer">
          Submission JSON ↗
        </a>
        {r.spotify.playlist_url && (
          <a className="ui-link" href={r.spotify.playlist_url} target="_blank" rel="noreferrer">
            Open the playlist ↗
          </a>
        )}
        {live && <span style={{ color: DIM }}>Updates live</span>}
      </div>
      <p style={{ margin: '12px 0 0', font: `10px ${MONO}`, letterSpacing: '0.06em', lineHeight: 1.6, color: DIM }}>
        A curator-owned playlist, not Spotify editorial. No stream counts: the Spotify Web API reports none for a playlist.
      </p>
    </Panel>
  )
}

/** The curator's words, the fit rating, and the hash that pins them to the payout. */
function DecisionBlock({ decision: d }: { decision: Decision }) {
  return (
    <div style={{ marginTop: 18, borderTop: `1px solid ${LINE}`, paddingTop: 16 }}>
      <Eyebrow color={d.accepted ? OK : INK}>{d.accepted ? "Curator's note" : "Curator's feedback"}</Eyebrow>
      <blockquote style={{ margin: '12px 0 0', padding: '12px 16px', borderLeft: `2px solid ${d.accepted ? OK : LINE_2}`, background: BG, fontSize: 15, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
        {d.feedback}
      </blockquote>
      <div style={{ marginTop: 10 }}>
        <KV k="Fit rating">{d.fit_rating === null ? 'not given' : `${d.fit_rating} / 5`}</KV>
        <KV k="Feedback hash">
          <code style={{ font: `12px ${MONO}`, wordBreak: 'break-all' }}>{d.feedback_hash}</code>
        </KV>
      </div>
      <details style={{ marginTop: 8 }}>
        <summary style={{ cursor: 'pointer', font: `11px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: MUTED }}>How to check it</summary>
        <p style={{ margin: '8px 0 0', font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>{d.verify_hash}</p>
        <pre style={{ margin: '8px 0 0', padding: 12, borderRadius: 3, background: BG, border: `1px solid ${LINE}`, color: MUTED_2, font: `11px ${MONO}`, lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
          {d.hash_preimage}
        </pre>
      </details>
    </div>
  )
}

/** Whether the curator kept what they accepted. Nobody paid for time on the playlist. */
function KeptBlock({ k }: { k: KeptCheck }) {
  const label: Record<KeptCheck['status'], { text: string; color: string }> = {
    not_added: { text: 'Not on the playlist yet', color: WARN },
    watching: { text: 'On the playlist · watching', color: WARN },
    kept: { text: `Kept ${k.kept_after_days}+ days`, color: OK },
    removed: { text: `Removed within ${k.kept_after_days} days`, color: BAD },
  }
  const s = label[k.status]
  return (
    <div style={{ marginTop: 16, borderTop: `1px solid ${LINE}`, paddingTop: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Kept check</Eyebrow>
        <span style={{ font: `10px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: s.color }}>{s.text}</span>
      </div>
      <div style={{ marginTop: 8 }}>
        <KV k="Added">{fmtDate(k.added_at)}</KV>
        <KV k="Last checked">
          {fmtDate(k.last_checked_at)}
          {k.on_playlist_at_last_check === null ? '' : k.on_playlist_at_last_check ? ' · on the playlist' : ' · not found'}
        </KV>
        {k.removed_at && <KV k="Removed">{fmtDate(k.removed_at)}</KV>}
      </div>
      <p style={{ margin: '8px 0 0', font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>{k.note}</p>
    </div>
  )
}

/**
 * The paying wallet rates how useful the feedback was. The signature is a
 * personal_sign of the exact message the API names, so no login is needed.
 */
function RateFeedback({ r, wallet, onRated }: { r: ReceiptData; wallet: Hex | null; onRated: (r: ReceiptData) => void }) {
  const d = r.decision!
  const [value, setValue] = useState(4)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  if (d.artist_rating !== null) {
    return (
      <div style={{ marginTop: 14 }}>
        <KV k="Your rating">
          {d.artist_rating} / 5 for usefulness{d.artist_rated_at ? ` · ${fmtDate(d.artist_rated_at)}` : ''}
        </KV>
      </div>
    )
  }
  if (!d.rate) return null

  if (!isPayerOf(r, wallet)) {
    return (
      <p style={{ margin: '14px 0 0', font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>
        Not rated yet. The wallet that paid can rate this feedback from 1 to 5; ratings feed the curator&rsquo;s public record.
      </p>
    )
  }
  const payer = wallet

  async function rate() {
    setBusy(true)
    setErr(null)
    try {
      const message = d.rate!.message.replace('<usefulness>', String(value))
      await signAndPost(payer, message, d.rate!.url, { usefulness: value })
      // The rate response carries no track details; re-read the full submission.
      const fresh = await fetch(r.receipt_url).then((x) => (x.ok ? x.json() : null))
      if (fresh) onRated(fresh)
    } catch (e) {
      setErr(explain(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div style={{ marginTop: 16, borderTop: `1px solid ${LINE}`, paddingTop: 14 }}>
      <Eyebrow>Rate this feedback</Eyebrow>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            className={`ui-btn ui-btn--sm ${value === n ? 'ui-btn--light' : 'ui-btn--ghost'}`}
            aria-pressed={value === n}
            onClick={() => setValue(n)}
          >
            {n}
          </button>
        ))}
        <button type="button" className="ui-btn ui-btn--accent ui-btn--sm" disabled={busy} onClick={rate}>
          {busy ? 'Sign in your wallet…' : 'Sign and rate'}
        </button>
      </div>
      <p style={{ margin: '8px 0 0', font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>
        1 is useless, 5 is very useful. A free signature, no transaction. It feeds the curator&rsquo;s public record.
      </p>
      {err && <Notice tone="bad">{err}</Notice>}
    </div>
  )
}

/**
 * The paying wallet can report a review that was not a real one. Quiet on
 * purpose: a link, not a button, and the form says up front that disagreeing
 * with the decision is not a reason.
 */
function ReportReview({ r, wallet, onFiled }: { r: ReceiptData; wallet: Hex | null; onFiled: (r: ReceiptData) => void }) {
  const c = r.decision!.complain!
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState<string | null>(null)
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  if (!isPayerOf(r, wallet)) return null
  const payer = wallet
  const tooLong = details.length > 500

  async function report() {
    if (!reason) return
    setBusy(true)
    setErr(null)
    try {
      const message = c.message.replace('<reason>', reason)
      const extra = details.trim() ? { details: details.trim() } : {}
      await signAndPost(payer, message, c.url, { reason, ...extra })
      const fresh = await fetch(r.receipt_url).then((x) => (x.ok ? x.json() : null))
      if (fresh) onFiled(fresh)
    } catch (e) {
      setErr(explain(e))
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <div style={{ marginTop: 12, font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>
        <button type="button" className="ui-link" onClick={() => setOpen(true)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit', color: MUTED }}>
          Report this review
        </button>
        {c.window_ends_at && <span style={{ color: DIM }}> · open until {fmtDate(c.window_ends_at)}</span>}
      </div>
    )
  }

  return (
    <div style={{ marginTop: 16, borderTop: `1px solid ${LINE}`, paddingTop: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Report this review</Eyebrow>
        <button type="button" className="ui-link" onClick={() => setOpen(false)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: `11px ${MONO}`, color: MUTED }}>
          Cancel
        </button>
      </div>
      <Notice tone="warn">
        <b>{c.not_valid}</b>
      </Notice>
      <fieldset style={{ border: 'none', margin: '14px 0 0', padding: 0, display: 'grid', gap: 8 }}>
        <legend style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED, marginBottom: 8, padding: 0 }}>What was wrong with it</legend>
        {c.reasons.map((x) => (
          <label key={x.id} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, cursor: 'pointer' }}>
            <input type="radio" name={`complaint-${r.submission_id ?? r.receipt_url}`} value={x.id} checked={reason === x.id} onChange={() => setReason(x.id)} style={{ accentColor: INK }} />
            {x.label}
          </label>
        ))}
      </fieldset>
      <label style={{ display: 'flex', flexDirection: 'column', gap: 7, marginTop: 14 }}>
        <span style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Details · optional · {details.length}/500</span>
        <textarea
          className="ui-input"
          rows={3}
          value={details}
          onChange={(e) => setDetails(e.target.value)}
          style={{ background: BG, border: `1px solid ${tooLong ? BAD : LINE_2}`, borderRadius: 2, color: INK, padding: '10px 12px', font: 'inherit', fontSize: 14, lineHeight: 1.5, resize: 'vertical' }}
        />
      </label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 12 }}>
        <button type="button" className="ui-btn ui-btn--danger ui-btn--sm" disabled={busy || !reason || tooLong} onClick={report}>
          {busy ? 'Sign in your wallet…' : 'Sign and report'}
        </button>
        <span style={{ font: `11px ${MONO}`, color: MUTED, lineHeight: 1.6 }}>A free signature from the wallet that paid. One report per review.</span>
      </div>
      {c.what_happens && <p style={{ margin: '10px 0 0', font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>{c.what_happens}</p>}
      {err && <Notice tone="bad">{err}</Notice>}
    </div>
  )
}

/** A filed complaint: under review, upheld with its refund, or dismissed with the reason. */
function ComplaintStatus({ c }: { c: Complaint }) {
  const tone =
    c.status === 'upheld'
      ? { text: 'Upheld · refunded', color: BAD }
      : c.status === 'dismissed'
        ? { text: 'Dismissed', color: MUTED_2 }
        : { text: 'Under review', color: WARN }
  return (
    <div style={{ marginTop: 16, borderTop: `1px solid ${LINE}`, paddingTop: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow>Your report</Eyebrow>
        <span style={{ font: `10px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: tone.color }}>{tone.text}</span>
      </div>
      <div style={{ marginTop: 8 }}>
        <KV k="Reason">{c.reason_label}</KV>
        {c.details && <KV k="Details">{c.details}</KV>}
        <KV k="Filed">{fmtDate(c.filed_at)}</KV>
        {c.resolved_at && <KV k="Resolved">{fmtDate(c.resolved_at)}</KV>}
        {c.resolution_note && <KV k="Ruling">{c.resolution_note}</KV>}
        {c.status === 'upheld' && c.refund_tx_url && (
          <KV k="Refund">
            <a className="ui-link" href={c.refund_tx_url} target="_blank" rel="noreferrer" style={{ font: `12px ${MONO}` }}>
              refund transaction ↗
            </a>
          </KV>
        )}
      </div>
    </div>
  )
}

function Step({ n, title, detail, state, href, last }: { n: number; title: string; detail: string; state: StepState; href?: string | null; last: boolean }) {
  const color = state === 'done' ? OK : state === 'now' ? WARN : state === 'failed' ? BAD : DIM
  const mark = state === 'done' ? '✓' : state === 'failed' ? '✕' : String(n)
  return (
    <li style={{ display: 'flex', gap: 14, padding: '14px 0', borderBottom: last ? 'none' : `1px solid ${LINE}`, alignItems: 'flex-start' }}>
      <span
        aria-hidden
        style={{
          width: 24,
          height: 24,
          flex: '0 0 auto',
          borderRadius: 2,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          font: `11px ${MONO}`,
          color: state === 'todo' ? DIM : '#0B0B0A',
          background: state === 'todo' ? 'transparent' : color,
          border: `1px solid ${state === 'todo' ? LINE_2 : color}`,
        }}
      >
        {mark}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontWeight: 700, color: state === 'todo' ? MUTED : INK }}>{title}</div>
        <div style={{ font: `12px ${MONO}`, color: MUTED, marginTop: 3, lineHeight: 1.5 }}>{detail}</div>
      </div>
      {href && (
        <a className="ui-link" style={{ font: `11px ${MONO}`, whiteSpace: 'nowrap', paddingTop: 3 }} href={href} target="_blank" rel="noreferrer">
          proof ↗
        </a>
      )}
    </li>
  )
}

/** " · paid as 0.00055 ETH via Uniswap", or why USDC was paid instead. Empty for plain USDC payouts. */
function payoutNote(p: { token_chosen: string; status: string; amount_out_atomic: string | null } | null | undefined): string {
  if (!p || p.status === 'usdc') return ''
  if (p.status === 'swapped' && p.amount_out_atomic) {
    const amount = Number(p.amount_out_atomic) / 1e18
    return ` · paid as ${amount.toPrecision(3)} ${p.token_chosen} via Uniswap`
  }
  return ` · asked for ${p.token_chosen}, paid in USDC (swap fallback)`
}
