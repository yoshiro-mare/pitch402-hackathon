'use client'

/**
 * The "which wallet?" dialog. Mounted once in the root layout; connect() in
 * ./wallet opens it whenever more than one browser wallet is installed, so
 * buying a spot and curator sign-in both get the same choice.
 */
import { useEffect, useState } from 'react'
import { registerWalletPicker, type WalletOption } from './wallet'
import { BG, DIM, INK, LINE_2, MONO, MUTED, PANEL } from './theme'

const LAST_KEY = 'pitch402.wallet'

type Pending = { options: WalletOption[]; resolve: (pick: WalletOption | null) => void }

export default function WalletPicker() {
  const [pending, setPending] = useState<Pending | null>(null)

  useEffect(
    () =>
      registerWalletPicker(
        (options) =>
          new Promise((resolve) => {
            // The wallet used last time goes first; every option stays a click away.
            const last = localStorage.getItem(LAST_KEY)
            const sorted = [...options].sort((a, b) => Number(b.info.rdns === last) - Number(a.info.rdns === last))
            setPending({ options: sorted, resolve })
          }),
      ),
    [],
  )

  useEffect(() => {
    if (!pending) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && finish(null)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  function finish(pick: WalletOption | null) {
    if (pick) localStorage.setItem(LAST_KEY, pick.info.rdns)
    pending?.resolve(pick)
    setPending(null)
  }

  if (!pending) return null
  const last = typeof window !== 'undefined' ? localStorage.getItem(LAST_KEY) : null

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wallet-picker-title"
      onClick={() => finish(null)}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1000,
        background: 'rgba(0,0,0,0.6)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 20,
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ background: PANEL, border: `1px solid ${LINE_2}`, borderRadius: 8, padding: 20, width: '100%', maxWidth: 360 }}
      >
        <div id="wallet-picker-title" style={{ font: `11px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: MUTED }}>
          Choose a wallet
        </div>
        <div style={{ display: 'grid', gap: 8, marginTop: 14 }}>
          {pending.options.map((o) => (
            <button
              key={o.info.uuid}
              onClick={() => finish(o)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                width: '100%',
                padding: '12px 14px',
                background: BG,
                color: INK,
                border: `1px solid ${LINE_2}`,
                borderRadius: 6,
                cursor: 'pointer',
                font: 'inherit',
                fontSize: 15,
                textAlign: 'left',
              }}
            >
              {/* Icons are data: URIs supplied by the wallet itself, per EIP-6963. */}
              {o.info.icon.startsWith('data:image/') ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={o.info.icon} alt="" width={28} height={28} style={{ borderRadius: 6 }} />
              ) : (
                <span style={{ width: 28, height: 28 }} />
              )}
              <span style={{ flex: 1 }}>{o.info.name}</span>
              {o.info.rdns === last && <span style={{ font: `10px ${MONO}`, color: DIM, textTransform: 'uppercase' }}>last used</span>}
            </button>
          ))}
        </div>
        <button
          onClick={() => finish(null)}
          style={{ marginTop: 14, background: 'none', border: 'none', color: MUTED, cursor: 'pointer', font: 'inherit', fontSize: 13, padding: 0 }}
        >
          Cancel
        </button>
        <p style={{ color: DIM, fontSize: 12, marginTop: 12, marginBottom: 0 }}>
          Only browser-extension wallets are listed. Payments and sign-in use Base Sepolia.
        </p>
      </div>
    </div>
  )
}
