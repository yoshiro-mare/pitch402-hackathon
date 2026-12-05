'use client'

/**
 * What the artist sees after paying: the song, the money, and where the review
 * is, as four steps that each link to their proof. While the curator has not
 * decided, it re-reads the submission every 15 seconds, so an accept or a
 * refund shows up without a reload.
 */
import { useEffect, useState } from 'react'
import { EXPLORER } from './wallet'
import { Art, BAD, Chip, DIM, Eyebrow, INK, LINE, LINE_2, MONO, MUTED, MUTED_2, OK, Panel, StatusPill, UIStyles, WARN, fmtDate, timeLeft, usd } from './ui'

export type ReceiptData = {
  receipt_url: string
  status: string
  status_note: string
  status_reason?: string | null
  deadline: string | null
  decided_at?: string | null
  spot: number
  term: string
  amount_paid: string
  currency: string
  track_uri: string
  track: { name: string; artist: string; album_image: string | null; url: string } | null
  payment: { network_name: string; settled: boolean; transaction?: string | null }
  escrow: {
    open_tx_url: string | null
    close_tx_url: string | null
    payout_on_accept?: { curator: string; platform_fee: string; fee_bps: number }
  }
  spotify: { status: string; position?: number; playlist_url?: string }
}

const OPEN = new Set(['pending_review', 'accepted'])

type StepState = 'done' | 'now' | 'todo' | 'failed'

export default function ReceiptCard({ initial, tx }: { initial: ReceiptData; tx: string | null }) {
  const [r, setR] = useState(initial)
  const [, tick] = useState(0)

  useEffect(() => setR(initial), [initial])

  // Follow the review until it closes; the countdown re-renders with it.
  useEffect(() => {
    if (!OPEN.has(r.status)) return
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
  }, [r.status, r.receipt_url])

  const settledTx = tx ?? r.payment.transaction ?? null
  const placed = r.status === 'placed' || r.status === 'completed'
  const refunded = r.status === 'rejected' || r.status === 'expired'
  const left = timeLeft(r.deadline)
  const split = r.escrow.payout_on_accept

  const steps: { title: string; detail: string; state: StepState; href?: string | null }[] = [
    {
      title: 'Paid',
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
      title: placed ? 'Curator accepted' : refunded ? (r.status === 'expired' ? 'No decision in time' : 'Curator declined') : 'Curator reviewing',
      detail: placed
        ? `Decided ${fmtDate(r.decided_at ?? null)}`
        : refunded
          ? `Refunded in full${r.status_reason ? ` · “${r.status_reason}”` : ''}`
          : left
            ? `Decides by ${fmtDate(r.deadline)} · ${left}`
            : 'Deadline passed · refunding',
      state: placed ? 'done' : refunded ? 'failed' : 'now',
      href: refunded ? r.escrow.close_tx_url : null,
    },
    {
      title: placed ? `On the playlist${r.spotify.position !== undefined ? ` · #${r.spotify.position + 1}` : ''}` : refunded ? 'Not placed' : 'Placed on Spotify',
      detail: placed
        ? split
          ? `Escrow released: ${usd(split.curator)} to the curator, ${usd(split.platform_fee)} fee`
          : 'Escrow released to the curator'
        : refunded
          ? 'The money is back in your wallet'
          : 'Happens the moment the curator accepts',
      state: placed ? 'done' : refunded ? 'failed' : 'todo',
      href: placed ? r.spotify.playlist_url ?? r.escrow.close_tx_url : null,
    },
  ]

  return (
    <Panel style={{ marginTop: 16, borderColor: placed ? `color-mix(in oklch, ${OK} 40%, ${LINE})` : LINE_2 }}>
      <UIStyles />
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow dash>Receipt · spot {r.spot}</Eyebrow>
        <StatusPill status={r.status} />
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap', marginTop: 18 }}>
        <Art src={r.track?.album_image} size={76} />
        <div style={{ flex: '1 1 240px', minWidth: 0 }}>
          <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: '-0.03em', lineHeight: 1.15 }}>{r.track?.name ?? r.track_uri}</div>
          {r.track && <div style={{ color: MUTED_2, marginTop: 3 }}>{r.track.artist}</div>}
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
            <Chip>Spot {r.spot}</Chip>
            <Chip>{r.term}</Chip>
            <Chip>{r.payment.network_name}</Chip>
          </div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <Eyebrow style={{ justifyContent: 'flex-end' }}>Paid</Eyebrow>
          <div style={{ font: `30px ${MONO}`, letterSpacing: '-0.03em', marginTop: 6 }}>{usd(r.amount_paid)}</div>
          <div style={{ font: `11px ${MONO}`, color: MUTED, marginTop: 4 }}>{r.currency} · {placed ? 'released to the curator' : refunded ? 'refunded in full' : 'refunded if not placed'}</div>
        </div>
      </div>

      <ol style={{ listStyle: 'none', margin: '22px 0 0', padding: 0, borderTop: `1px solid ${LINE}` }}>
        {steps.map((s, i) => (
          <Step key={i} n={i + 1} {...s} last={i === steps.length - 1} />
        ))}
      </ol>

      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', marginTop: 16, font: `11px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase' }}>
        <a className="ui-link" href={r.receipt_url} target="_blank" rel="noreferrer">
          Submission JSON ↗
        </a>
        {r.spotify.playlist_url && (
          <a className="ui-link" href={r.spotify.playlist_url} target="_blank" rel="noreferrer">
            Open the playlist ↗
          </a>
        )}
        {OPEN.has(r.status) && <span style={{ color: DIM }}>Updates live</span>}
      </div>
    </Panel>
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
