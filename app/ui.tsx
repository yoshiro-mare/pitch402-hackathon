'use client'

/**
 * The landing page's visual language as reusable pieces, so the curator desk
 * and the receipt card read as the same product.
 *
 * Rules the pieces encode:
 * - Archivo for anything a person reads as words: titles, names, sentences.
 * - JetBrains Mono only for data and labels: amounts, ids, addresses, and the
 *   small uppercase eyebrows the landing uses above every block.
 * - Sharp corners (2–4px), 1px lines, PANEL on BG. Colour only means something:
 *   ACCENT for actions, OK/WARN/BAD for state, the tier ramp for price bands.
 */
import type { CSSProperties, ReactNode } from 'react'
import { ACCENT, BAD, BG, DIM, INK, LINE, LINE_2, MONO, MUTED, MUTED_2, OK, PANEL, PANEL_2, WARN, tierStyle } from './theme'

export const UI_CSS = `
.ui-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px;
  border-radius: 2px; border: 1px solid transparent; cursor: pointer; white-space: nowrap;
  font-family: inherit; font-weight: 700; font-size: 14px; letter-spacing: -0.01em; padding: 11px 18px;
  transition: background .15s ease, color .15s ease, border-color .15s ease; text-decoration: none; }
.ui-btn:disabled { opacity: .45; cursor: not-allowed; }
.ui-btn--accent { background: ${ACCENT}; color: #FFFFFF; }
.ui-btn--accent:hover:not(:disabled) { background: ${INK}; color: ${BG}; }
.ui-btn--light { background: ${INK}; color: ${BG}; }
.ui-btn--light:hover:not(:disabled) { background: ${ACCENT}; color: #FFFFFF; }
.ui-btn--ghost { background: transparent; color: ${INK}; border-color: ${LINE_2}; font-weight: 600; }
.ui-btn--ghost:hover:not(:disabled) { border-color: ${INK}; }
.ui-btn--danger { background: transparent; color: ${INK}; border-color: ${LINE_2}; font-weight: 600; }
.ui-btn--danger:hover:not(:disabled) { border-color: ${BAD}; color: ${BAD}; }
.ui-btn--sm { padding: 7px 12px; font: 500 11px ${MONO}; letter-spacing: .1em; text-transform: uppercase; }
.ui-link { color: ${INK}; text-decoration: underline; text-decoration-color: ${LINE_2}; text-underline-offset: 3px; }
.ui-link:hover { color: ${ACCENT}; text-decoration-color: ${ACCENT}; }
.ui-card { transition: border-color .15s ease; }
.ui-card:hover { border-color: ${LINE_2}; }
.ui-input:focus { outline: none; border-color: ${ACCENT}; }
`

/** Mount once per page that uses these pieces. */
export function UIStyles() {
  return <style>{UI_CSS}</style>
}

/** The small uppercase mono line the landing puts above every block. */
export function Eyebrow({ children, dash, color = MUTED, style }: { children: ReactNode; dash?: boolean; color?: string; style?: CSSProperties }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, font: `11px ${MONO}`, letterSpacing: '0.16em', textTransform: 'uppercase', color, ...style }}>
      {dash && <span style={{ width: 26, height: 1, background: ACCENT, flex: '0 0 auto' }} />}
      <span>{children}</span>
    </div>
  )
}

/** Page title: the landing's uppercase display type. */
export function Title({ children, size = 'clamp(36px,6vw,76px)' }: { children: ReactNode; size?: string }) {
  return (
    <h1 style={{ margin: '18px 0 0', fontSize: size, lineHeight: 0.9, letterSpacing: '-0.05em', fontWeight: 800, textTransform: 'uppercase' }}>
      {children}
    </h1>
  )
}

/** A numbered section, as on the landing: eyebrow, big title, optional right side. */
export function Section({ index, eyebrow, title, aside, children }: { index: string; eyebrow: string; title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section style={{ borderTop: `1px solid ${LINE}`, marginTop: 'clamp(40px,6vw,72px)', paddingTop: 22 }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', marginBottom: 20 }}>
        <div>
          <Eyebrow>
            {index} · {eyebrow}
          </Eyebrow>
          <h2 style={{ margin: '12px 0 0', fontSize: 'clamp(24px,3vw,38px)', lineHeight: 1, letterSpacing: '-0.04em', fontWeight: 800, textTransform: 'uppercase' }}>{title}</h2>
        </div>
        {aside}
      </div>
      {children}
    </section>
  )
}

export function Panel({ children, style, hover }: { children: ReactNode; style?: CSSProperties; hover?: boolean }) {
  return (
    <div className={hover ? 'ui-card' : undefined} style={{ background: PANEL, border: `1px solid ${LINE}`, borderRadius: 4, padding: 'clamp(16px,2.2vw,24px)', ...style }}>
      {children}
    </div>
  )
}

/** A big number with a mono label, like the landing's "Next free spot" tile. */
export function Stat({ label, value, unit, tone }: { label: string; value: ReactNode; unit?: string; tone?: 'ok' | 'warn' | 'bad' }) {
  const color = tone === 'ok' ? OK : tone === 'warn' ? WARN : tone === 'bad' ? BAD : INK
  return (
    <div style={{ background: PANEL, border: `1px solid ${LINE}`, borderRadius: 3, padding: '16px 18px', minWidth: 0 }}>
      <div style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>{label}</div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6, marginTop: 10 }}>
        <span style={{ fontSize: 'clamp(28px,3vw,40px)', fontWeight: 800, letterSpacing: '-0.05em', lineHeight: 0.9, color }}>{value}</span>
        {unit && <span style={{ font: `11px ${MONO}`, color: MUTED }}>{unit}</span>}
      </div>
    </div>
  )
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 8 }}>{children}</div>
}

/** A small mono tag. Pass colours for tier chips; default is a quiet outline. */
export function Chip({ children, bg, fg, border }: { children: ReactNode; bg?: string; fg?: string; border?: string }) {
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        font: `10px ${MONO}`,
        letterSpacing: '0.12em',
        textTransform: 'uppercase',
        padding: '4px 8px',
        borderRadius: 2,
        background: bg ?? 'transparent',
        color: fg ?? MUTED_2,
        border: `1px solid ${border ?? (bg ? 'transparent' : LINE_2)}`,
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  )
}

/** The tier colour ramp from the landing, keyed by tier id so editing a price does not repaint it. */
const TIER_BASE_PRICE: Record<string, string> = { top: '10', front: '5', mid: '3', shelf: '1' }
export function tierColors(tierId: string) {
  return tierStyle(TIER_BASE_PRICE[tierId] ?? '1')
}

const STATUS_TONE: Record<string, { label: string; color: string }> = {
  pending_review: { label: 'In review', color: WARN },
  accepted: { label: 'Verifying', color: WARN },
  placed: { label: 'Placed · paid', color: OK },
  completed: { label: 'Term done', color: OK },
  rejected: { label: 'Rejected · refunded', color: MUTED_2 },
  expired: { label: 'Expired · refunded', color: BAD },
  legacy: { label: 'Direct pay', color: MUTED_2 },
}

/** A dot and a word for a submission's state. */
export function StatusPill({ status }: { status: string }) {
  const s = STATUS_TONE[status] ?? { label: status, color: MUTED }
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, font: `10px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: s.color, whiteSpace: 'nowrap' }}>
      <span style={{ width: 7, height: 7, borderRadius: 7, background: s.color }} />
      {s.label}
    </span>
  )
}

/** Album art, or a ruled placeholder when Spotify could not return it. */
export function Art({ src, size = 64 }: { src?: string | null; size?: number }) {
  return src ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" width={size} height={size} style={{ width: size, height: size, borderRadius: 2, objectFit: 'cover', flex: '0 0 auto', background: PANEL_2 }} />
  ) : (
    <div style={{ width: size, height: size, borderRadius: 2, flex: '0 0 auto', background: `repeating-linear-gradient(135deg, ${PANEL_2} 0 6px, ${BG} 6px 12px)`, border: `1px solid ${LINE}` }} />
  )
}

export function Field({ label, children, style }: { label: ReactNode; children: ReactNode; style?: CSSProperties }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 7, minWidth: 0, ...style }}>
      <span style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>{label}</span>
      {children}
    </label>
  )
}

export const inputStyle: CSSProperties = {
  background: BG,
  border: `1px solid ${LINE_2}`,
  borderRadius: 2,
  color: INK,
  padding: '0 12px',
  height: 42,
  font: `14px ${MONO}`,
  width: '100%',
  boxSizing: 'border-box',
}

export function Notice({ tone, children }: { tone: 'ok' | 'bad' | 'warn'; children: ReactNode }) {
  const c = tone === 'ok' ? OK : tone === 'bad' ? BAD : WARN
  return (
    <div
      role="status"
      style={{
        marginTop: 16,
        padding: '12px 16px',
        borderRadius: 3,
        background: `color-mix(in oklch, ${c} 10%, ${BG})`,
        border: `1px solid color-mix(in oklch, ${c} 32%, ${BG})`,
        color: INK,
        fontSize: 14,
      }}
    >
      {children}
    </div>
  )
}

/** A mono key/value line, for receipts and details. */
export function KV({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(90px,140px) 1fr', gap: 12, padding: '9px 0', borderTop: `1px solid ${LINE}`, alignItems: 'baseline' }}>
      <span style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>{k}</span>
      <span style={{ fontSize: 14, minWidth: 0, wordBreak: 'break-word' }}>{children}</span>
    </div>
  )
}

export function shortAddr(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`
}

export function fmtDate(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** "2d 23h left", "4h 10m left", or null once it has passed. */
export function timeLeft(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null
  const ms = Date.parse(iso) - now
  if (ms <= 0) return null
  const m = Math.floor(ms / 60_000)
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  return d > 0 ? `${d}d ${h}h left` : h > 0 ? `${h}h ${m % 60}m left` : `${m}m left`
}

/** Money as a fixed two-decimal string, for columns that should line up. */
export function usd(v: string | number): string {
  return Number(v).toFixed(2)
}

export { ACCENT, BAD, BG, DIM, INK, LINE, LINE_2, MONO, MUTED, MUTED_2, OK, PANEL, PANEL_2, WARN }
