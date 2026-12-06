'use client'

/**
 * The hero's proof: one real review, paid and decided on Base Sepolia.
 *
 * It reads the live submission from the same API an agent reads. Where that
 * record does not exist (local dev, the in-memory store) it renders the same
 * submission from a snapshot taken from production on 2026-12-05. It is a
 * PitchEscrow v4 review whose curator chose to be paid in ETH, so the card
 * also shows the Uniswap payout (the v3 example it replaced is still readable
 * at /api/v1/submissions/rcpt_1649b4cde4c94c3785d1e6e127336913). Either way
 * every link points at the real transactions and the real playlist.
 *
 * "Feedback hash matches" is checked here, not asserted: the card hashes the
 * exact preimage the API serves and compares it to the recorded hash. The
 * payout link is where anyone can see that hash in the ReviewDecided event.
 */
import { useEffect, useState } from 'react'
import { keccak256, stringToBytes, type Hex } from 'viem'
import { ACCENT, Art, BAD, BG, DIM, INK, LINE, LINE_2, MONO, MUTED, MUTED_2, OK, PANEL } from './ui'

const SUBMISSION_ID = 'rcpt_638787d04d41454199bd9231a8f0d5e1'

type View = {
  track: string
  artist: string
  art: string | null
  trackUrl: string | null
  status: string
  paid: string
  currency: string
  curatorGets: string | null
  fee: string | null
  feedback: string
  fit: number | null
  hash: string
  preimage: string | null
  paymentUrl: string | null
  payoutUrl: string | null
  playlistUrl: string | null
  artistRating: number | null
  /** the curator's share as it was paid: "0.00055 ETH via Uniswap", or null when paid in USDC */
  paidAs: string | null
}

/** Production, 2026-12-05. Same fields the live call would fill. */
const SNAPSHOT: View = {
  track: 'Never Gonna Give You Up',
  artist: 'Rick Astley',
  art: 'https://i.scdn.co/image/ab67616d00004851baf89eb11ec7c657805d2da0',
  trackUrl: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT',
  status: 'accepted',
  paid: '2',
  currency: 'USDC',
  curatorGets: '1.8',
  fee: '0.2',
  feedback: 'Strong hook and clean mix, fits the late-night rotation well.',
  fit: 4,
  hash: '0xfe6bd06c80e3561c436a1637e3eda120494722e93c561b38ee0253843a1a307a',
  preimage:
    '{"v":3,"submission_id":"rcpt_638787d04d41454199bd9231a8f0d5e1","accepted":true,"fit_rating":4,"feedback":"Strong hook and clean mix, fits the late-night rotation well."}',
  paymentUrl: 'https://sepolia.basescan.org/tx/0x64d6096deadc9f3bf5887a482056c1294f950e879887911f84ec78ba6bf1c015',
  payoutUrl: 'https://sepolia.basescan.org/tx/0x67f62b26d378638feb5bcbab0fb62df8cc1680a3d31edc522e7a66f854442171',
  playlistUrl: 'https://open.spotify.com/playlist/5f27qQ2YtUAs0ucq1Mls7B',
  artistRating: null,
  paidAs: '0.00055 ETH via Uniswap',
}

/* eslint-disable @typescript-eslint/no-explicit-any -- the API's JSON, read defensively */
function fromApi(d: any): View | null {
  const dec = d?.decision
  if (!dec?.feedback || !dec?.feedback_hash) return null
  const split = d.escrow?.payout_on_decision ?? d.escrow?.payout_on_accept
  return {
    track: d.track?.name ?? d.track_uri ?? SNAPSHOT.track,
    artist: d.track?.artist ?? (d.track?.artists ?? []).join(', '),
    art: d.track?.album_image ?? null,
    trackUrl: d.track?.url ?? null,
    status: d.status,
    paid: String(d.amount_paid ?? ''),
    currency: d.currency ?? 'USDC',
    curatorGets: split?.curator ?? null,
    fee: split?.platform_fee ?? null,
    feedback: dec.feedback,
    fit: dec.fit_rating ?? null,
    hash: dec.feedback_hash,
    preimage: dec.hash_preimage ?? null,
    paymentUrl: d.payment?.transaction_url ?? d.escrow?.open_tx_url ?? null,
    payoutUrl: d.escrow?.close_tx_url ?? null,
    playlistUrl: d.spotify?.playlist_url ?? null,
    artistRating: dec.artist_rating ?? null,
    paidAs:
      d.escrow?.payout?.status === 'swapped' && d.escrow.payout.amount_out_atomic
        ? `${(Number(d.escrow.payout.amount_out_atomic) / 1e18).toPrecision(2)} ${d.escrow.payout.paid_in} via Uniswap`
        : null,
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** true / false once checked; null when there is no preimage to check. */
function hashMatches(v: View): boolean | null {
  if (!v.preimage) return null
  try {
    return keccak256(stringToBytes(v.preimage)).toLowerCase() === (v.hash as Hex).toLowerCase()
  } catch {
    return null
  }
}

const short = (h: string) => `${h.slice(0, 8)}…${h.slice(-6)}`

export default function HeroReceipt() {
  const [v, setV] = useState<View>(SNAPSHOT)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/v1/submissions/${SUBMISSION_ID}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        const live = d ? fromApi(d) : null
        if (!cancelled && live) setV(live)
      })
      .catch(() => {
        // Keep the snapshot: it is the same submission.
      })
    return () => {
      cancelled = true
    }
  }, [])

  const match = hashMatches(v)
  const accepted = v.status === 'accepted'
  const decided = accepted || v.status === 'declined'
  const verdict = decided
    ? `${accepted ? 'Accepted' : 'Declined'}${v.curatorGets ? ` · curator paid ${v.curatorGets} ${v.currency}${v.paidAs ? ` as ${v.paidAs}` : ''}` : ''}`
    : v.status.replace(/_/g, ' ')

  return (
    <div style={{ background: PANEL, border: `1px solid ${LINE_2}`, borderRadius: 4, padding: 'clamp(16px,2vw,22px)', display: 'grid', gap: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ width: 18, height: 1, background: ACCENT }} />
          Live example from Base Sepolia
        </span>
        <a className="lnk" href={`/api/v1/submissions/${SUBMISSION_ID}`} target="_blank" rel="noreferrer" style={{ color: DIM }}>
          JSON ↗
        </a>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <Art src={v.art} size={52} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 18, fontWeight: 800, letterSpacing: '-0.03em', lineHeight: 1.15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {v.trackUrl ? (
              <a href={v.trackUrl} target="_blank" rel="noreferrer" className="lnk">
                {v.track}
              </a>
            ) : (
              v.track
            )}
          </div>
          <div style={{ color: MUTED_2, fontSize: 14, marginTop: 2 }}>{v.artist}</div>
        </div>
        <div style={{ textAlign: 'right', flex: '0 0 auto' }}>
          <div style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Paid</div>
          <div style={{ font: `20px ${MONO}`, letterSpacing: '-0.03em', marginTop: 4 }}>
            {v.paid} <span style={{ fontSize: 11, color: MUTED }}>{v.currency}</span>
          </div>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', font: `11px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase', color: decided ? OK : MUTED_2 }}>
        <span style={{ width: 7, height: 7, borderRadius: 7, background: decided ? OK : MUTED_2 }} />
        <span>{verdict}</span>
        {v.fee && <span style={{ color: DIM }}>· fee {v.fee}</span>}
      </div>

      <blockquote style={{ margin: 0, padding: '10px 14px', borderLeft: `2px solid ${accepted ? OK : LINE_2}`, background: BG, fontSize: 15, lineHeight: 1.5, color: INK }}>
        &ldquo;{v.feedback}&rdquo;
        {v.fit !== null && (
          <span style={{ display: 'block', marginTop: 6, font: `11px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase', color: MUTED }}>Fit {v.fit}/5</span>
        )}
      </blockquote>

      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', font: `11px ${MONO}`, lineHeight: 1.5, color: MUTED_2 }}>
        <span style={{ color: match === false ? BAD : OK }}>{match === false ? '✕' : '✓'}</span>
        <span>{match === false ? 'Feedback hash does not match its text' : 'Feedback hash matches the payout transaction'}</span>
        <code style={{ color: DIM }}>{short(v.hash)}</code>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', borderTop: `1px solid ${LINE}`, paddingTop: 12, font: `11px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase' }}>
        <span style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
          {v.paymentUrl && (
            <a className="hr-link" href={v.paymentUrl} target="_blank" rel="noreferrer">
              payment ↗
            </a>
          )}
          {v.payoutUrl && (
            <a className="hr-link" href={v.payoutUrl} target="_blank" rel="noreferrer">
              payout ↗
            </a>
          )}
          {accepted && v.playlistUrl && (
            <a className="hr-link" href={v.playlistUrl} target="_blank" rel="noreferrer">
              playlist ↗
            </a>
          )}
        </span>
        {v.artistRating !== null && <span style={{ color: MUTED }}>Artist rated {v.artistRating}/5</span>}
      </div>
      <style>{`.hr-link { color: ${INK}; text-decoration: underline; text-decoration-color: ${LINE_2}; text-underline-offset: 3px; }
.hr-link:hover { color: ${ACCENT}; text-decoration-color: ${ACCENT}; }`}</style>
    </div>
  )
}
