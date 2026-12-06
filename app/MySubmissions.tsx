'use client'

/**
 * "Your submissions": every review a wallet paid for, so an artist can come
 * back and follow each track they pitched, not only the receipt that was on
 * screen when they paid. Reads GET /api/v1/submissions?payer=0x…, the same
 * list an agent can read. No sign-in: payments are public onchain already.
 */
import { useCallback, useEffect, useState } from 'react'
import type { ReceiptData } from './ReceiptCard'
import { Art, Chip, Eyebrow, INK, LINE, MONO, MUTED, Notice, Panel, WARN, inputStyle } from './ui'

type Row = ReceiptData & { overdue?: boolean; playlist_name?: string; added_at?: string; deadline?: string | null; decided_at?: string | null }

const STATUS: Record<string, { label: string; color: string }> = {
  pending_review: { label: 'In review', color: WARN },
  accepted: { label: 'Accepted', color: '#5FD07A' },
  declined: { label: 'Declined · feedback', color: INK },
  cancelled: { label: 'Refunded · curator passed', color: MUTED },
  expired: { label: 'Refunded · no decision', color: MUTED },
  // v1/v2 history stays readable
  placed: { label: 'Placed (v2)', color: MUTED },
  rejected: { label: 'Rejected (v2)', color: MUTED },
  completed: { label: 'Completed (v2)', color: MUTED },
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/

function when(iso: string | null | undefined): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export default function MySubmissions({ wallet, refreshKey, onOpen }: { wallet: string | null; refreshKey: number; onOpen: (r: ReceiptData) => void }) {
  const [address, setAddress] = useState(wallet ?? '')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  // A newly connected wallet replaces whatever was typed.
  useEffect(() => {
    if (wallet) setAddress(wallet)
  }, [wallet])

  const load = useCallback(async (who: string) => {
    if (!ADDRESS.test(who)) return
    setLoading(true)
    setErr(null)
    try {
      const res = await fetch(`/api/v1/submissions?payer=${who}`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error?.message ?? 'Could not load submissions')
      setRows(data.submissions as Row[])
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not load submissions')
      setRows(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (ADDRESS.test(address)) void load(address)
    // refreshKey: reload after a purchase on this page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, refreshKey])

  return (
    <Panel style={{ marginTop: 16 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <Eyebrow dash>Your submissions</Eyebrow>
        {rows && (
          <span style={{ font: `11px ${MONO}`, color: MUTED }}>
            {rows.length} paid · {rows.filter((r) => r.status === 'pending_review').length} in review
          </span>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          void load(address.trim())
        }}
        style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}
      >
        <input
          className="ui-input"
          style={{ ...inputStyle, flex: '1 1 320px', font: `13px ${MONO}` }}
          placeholder="0x… the wallet you paid from"
          value={address}
          onChange={(e) => setAddress(e.target.value.trim())}
          aria-label="Paying wallet"
        />
        <button type="submit" className="ui-btn ui-btn--ghost ui-btn--sm" disabled={!ADDRESS.test(address) || loading}>
          {loading ? 'Loading…' : 'Show'}
        </button>
      </form>
      <p style={{ margin: '8px 0 0', font: `11px ${MONO}`, lineHeight: 1.7, color: MUTED }}>
        Every review this wallet paid for, on any playlist. Connect your wallet or paste its address: payments are public onchain, so no sign-in.
      </p>

      {err && <Notice tone="bad">{err}</Notice>}
      {rows && rows.length === 0 && <p style={{ margin: '16px 0 0', color: MUTED, fontSize: 14 }}>No reviews paid from this wallet yet.</p>}

      {rows && rows.length > 0 && (
        <div style={{ marginTop: 16, borderTop: `1px solid ${LINE}` }}>
          {rows.map((r) => {
            const s = STATUS[r.status] ?? { label: r.status, color: MUTED }
            const pending = r.status === 'pending_review'
            return (
              <button
                key={r.submission_id}
                type="button"
                onClick={() => onOpen(r)}
                className="ms-row"
                style={{ display: 'grid', gridTemplateColumns: '44px minmax(0,1fr) auto', gap: 14, alignItems: 'center', width: '100%', padding: '14px 0', background: 'none', border: 'none', borderBottom: `1px solid ${LINE}`, color: INK, textAlign: 'left', cursor: 'pointer', font: 'inherit' }}
              >
                <Art src={r.track?.album_image} size={44} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {r.track?.name ?? r.track_uri}
                    {r.track?.artist && <span style={{ color: MUTED, fontWeight: 400 }}> · {r.track.artist}</span>}
                  </div>
                  <div style={{ font: `11px ${MONO}`, color: MUTED, marginTop: 4 }}>
                    {r.playlist_name ?? 'Playlist'} · {r.amount_paid} {r.currency}
                    {r.payment?.funding ? ` (paid in ${r.payment.funding.paid_with})` : ''} · paid {when(r.added_at)}
                    {pending ? (r.overdue ? ' · past deadline, refund due' : ` · decision by ${when(r.deadline)}`) : r.decided_at ? ` · decided ${when(r.decided_at)}` : ''}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Chip>
                    <span style={{ color: s.color }}>{s.label}</span>
                  </Chip>
                  <span style={{ font: `11px ${MONO}`, color: MUTED }}>Open ↓</span>
                </div>
              </button>
            )
          })}
        </div>
      )}
      <style>{`.ms-row:hover { background: rgba(255,255,255,0.03) !important; }`}</style>
    </Panel>
  )
}
