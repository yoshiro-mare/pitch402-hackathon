'use client'

import { useCallback, useEffect, useState } from 'react'
import type { Hex } from 'viem'
import { connect, explain, injected, payingFetch, settlementTx, usdcBalance, WalletError } from './wallet'
import HandToAgent from './HandToAgent'
import ReceiptCard, { type ReceiptData } from './ReceiptCard'
import { MAX_W } from './theme'
import { ACCENT, Art, BAD, BG, Chip, DIM, Eyebrow, Field, INK, KV, LINE, LINE_2, MONO, MUTED, MUTED_2, Notice, Panel, Stat, StatGrid, UIStyles, WARN, inputStyle, tierColors } from './ui'

type Tier = { id: string; label: string; from: number; to: number; price: string }

type Playlist = {
  id: string
  name: string
  cycle: number
  status: string
  spots_per_cycle: number
  spots_sold: number
  spots_remaining: number
  next_free_spot: number | null
  pricing: { tiers: Tier[]; term_multipliers: Record<string, number> }
  payment: { default_network: string; networks: NetworkInfo[] }
  sold: { spot: number; amount: string; term: string; added_at: string; receipt_url: string }[]
}

type NetworkInfo = {
  network: string
  name: string
  chain: string
  settlement: 'live' | 'unavailable'
  asset_address: string | null
  default?: boolean
}

type Quote = {
  spot: number
  term: string
  price: { amount: string; amount_atomic: string }
  tier: { id: string; label: string; from: number; to: number; price: string; spots_remaining: number }
  next_action: { method: string; url: string }
}

type Receipt = {
  receipt_id: string
  receipt_url: string
  status: string
  status_note: string
  deadline: string | null
  escrow: { contract: string | null; open_tx_url: string | null; close_tx_url: string | null }
  spot: number
  term: string
  amount_paid: string
  currency: string
  track_uri: string
  track: TrackInfo | null
  payment: { method: string; settled: boolean; network_name: string; note: string }
  spotify: { status: string; position?: number; playlist_url?: string; error?: string; reason?: string; retry_url?: string }
}

/**
 * What a POST without payment answers with: HTTP 402 carrying the x402
 * requirements an agent needs in order to pay. Nothing is bought here — the UI
 * has no wallet, so it shows the challenge rather than pretending to settle.
 */
type Challenge = {
  status: number
  body: {
    error?: string
    message?: string
    spot?: number
    term?: string
    price?: { amount: string; amount_atomic: string; currency: string }
    payment?: {
      selected_network: string
      settlement: string
      pay_to: string
      accepts?: { network: string; chain: string; amount: string; settlement: string }[]
    }
    [k: string]: unknown
  }
}

type TrackInfo = {
  uri: string
  name: string
  artist: string
  album: string
  album_image: string | null
  duration_ms: number
  explicit: boolean
  url: string
}

const API = '/api/v1/playlists/demo'

function mmss(ms: number): string {
  const total = Math.round(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/**
 * `selectedSpot` lets the landing page above drive this form. It is optional:
 * the demo still works standalone, defaulting to whatever the quote says is
 * free next.
 */
export default function Demo({ selectedSpot }: { selectedSpot?: number }) {
  const [playlist, setPlaylist] = useState<Playlist | null>(null)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [track, setTrack] = useState('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')
  // A price band, not a number. The quote above turns it into the slot.
  const [tier, setTier] = useState<string | null>(null)
  const [tierFull, setTierFull] = useState(false)
  const [quoting, setQuoting] = useState(false)
  const [requoted, setRequoted] = useState<string | null>(null)
  const [term, setTerm] = useState('cycle')
  const [network, setNetwork] = useState('base-sepolia')
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [trackInfo, setTrackInfo] = useState<TrackInfo | null>(null)
  const [trackErr, setTrackErr] = useState<string | null>(null)
  const [trackBusy, setTrackBusy] = useState(false)
  const [wallet, setWallet] = useState<Hex | null>(null)
  const [balance, setBalance] = useState<number | null>(null)
  const [receipt, setReceipt] = useState<Receipt | null>(null)
  const [paying, setPaying] = useState(false)
  const [showAgent, setShowAgent] = useState(false)
  const [tx, setTx] = useState<string | null>(null)
  const hasWallet = typeof window !== 'undefined' && injected() !== null
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const p = await fetch(API).then((r) => r.json())
    setPlaylist(p)
    return p as Playlist
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  /**
   * Ask the server which slot a band resolves to. The number shown on the card
   * is always the server's answer, never computed here, so what the buyer reads
   * is what a POST would charge for.
   */
  const quoteTier = useCallback(
    async (id: string, forTerm: string): Promise<Quote | null> => {
      setQuoting(true)
      try {
        const res = await fetch(`${API}/quote?tier=${id}&term=${forTerm}`)
        const data = await res.json()
        if (!res.ok) {
          setQuote(null)
          setTierFull(data.reason === 'tier_full')
          return null
        }
        setQuote(data)
        setTierFull(false)
        return data as Quote
      } catch {
        setQuote(null)
        return null
      } finally {
        setQuoting(false)
      }
    },
    [],
  )

  // Default to the cheapest band that still has a free slot — never spot 1.
  useEffect(() => {
    if (tier !== null || !playlist) return
    const cheapestOpen = [...playlist.pricing.tiers]
      .sort((a, b) => Number(a.price) - Number(b.price))
      .find((t) => remainingIn(t, playlist) > 0)
    if (cheapestOpen) setTier(cheapestOpen.id)
  }, [playlist, tier])

  // Re-quote whenever the band or the term changes.
  useEffect(() => {
    if (!tier) return
    setRequoted(null)
    void quoteTier(tier, term)
  }, [tier, term, quoteTier])

  // A spot picked in the landing grid upstairs selects the band it belongs to.
  useEffect(() => {
    if (!selectedSpot || !playlist) return
    const band = playlist.pricing.tiers.find((t) => selectedSpot >= t.from && selectedSpot <= t.to)
    if (band) setTier(band.id)
  }, [selectedSpot, playlist])

  /**
   * Resolve whatever is in the track box against the Spotify catalog so the
   * buyer sees the song before paying for the spot. Debounced, and cancelled on
   * every keystroke so a slow lookup cannot overwrite a newer one.
   */
  useEffect(() => {
    const value = track.trim()
    if (!value) {
      setTrackInfo(null)
      setTrackErr(null)
      return
    }
    let cancelled = false
    setTrackBusy(true)
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`${API}/quote?next=1&track_uri=${encodeURIComponent(value)}`)
        const data = await res.json()
        if (cancelled) return
        if (!res.ok) {
          setTrackInfo(null)
          setTrackErr(data.error?.message ?? 'Could not resolve that track')
        } else {
          setTrackInfo(data.track ?? null)
          setTrackErr(data.track_error ?? null)
        }
      } catch {
        if (!cancelled) {
          setTrackInfo(null)
          setTrackErr('Lookup failed')
        }
      } finally {
        if (!cancelled) setTrackBusy(false)
      }
    }, 400)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [track])

  // The slot and the amount both come from the quote, so the button can never
  // promise a price the server would not charge.
  const selected = quote?.spot ?? 0
  const amount = quote?.price.amount ?? null
  const selectedTotal = amount ? `${amount} USDC` : '—'
  const canBuy = quote !== null && !tierFull && !quoting

  async function connectWallet() {
    setError(null)
    try {
      const address = await connect()
      setWallet(address)
      setBalance(await usdcBalance(address))
    } catch (err) {
      setError(err instanceof WalletError ? err.message : explain(err))
    }
  }

  /**
   * Buy the spot for real: POST, get 402, sign the EIP-3009 authorization in
   * the wallet, retry with the payment attached. Same protocol an agent
   * speaks — the only difference is that a person approves the signature.
   */
  async function buyWithWallet(e: React.FormEvent) {
    e.preventDefault()
    if (!wallet) return connectWallet()
    if (!tier || !quote) return
    setPaying(true)
    setError(null)
    setChallenge(null)
    setReceipt(null)
    setTx(null)
    setRequoted(null)
    try {
      /*
        The card may be stale: someone else can take the quoted slot between
        load and click. Re-quote the same band first and charge only if the
        answer still names the slot on screen. If it moved, the card updates and
        nothing is paid — the next click buys what the buyer can now see.
      */
      const fresh = await quoteTier(tier, term)
      if (!fresh) {
        setRequoted('That tier just sold out. Pick another one.')
        return
      }
      if (fresh.spot !== quote.spot || fresh.price.amount !== quote.price.amount) {
        setRequoted(`Slot ${quote.spot} went while you were deciding. This is slot ${fresh.spot} at ${fresh.price.amount} USDC — nothing was charged.`)
        return
      }

      const price = fresh.price.amount
      const res = await payingFetch(wallet, price)(
        `${API}/spots/${fresh.spot}?term=${term}&network=base-sepolia`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ track_uri: track, buyer: wallet }),
        },
      )
      const data = await res.json()
      if (!res.ok) {
        // Lost the race inside the request: show the band's new slot, unpaid.
        setError(data.error?.message ?? data.message ?? 'Buy failed')
        if (tier) await quoteTier(tier, term)
      } else {
        setReceipt(data)
        // Settlement runs after the response, so the hash is in this header and
        // the receipt's own `settled` flag is still false at this instant.
        setTx(settlementTx(res))
        setBalance(await usdcBalance(wallet))

        // Re-read the receipt once settlement has had a moment to land, so the
        // panel ends up showing what the server recorded rather than what we
        // hoped for.
        setTimeout(async () => {
          try {
            const fresh = await fetch(data.receipt_url).then((r) => (r.ok ? r.json() : null))
            if (fresh) {
              setReceipt(fresh)
              if (fresh.payment?.transaction) setTx(fresh.payment.transaction)
            }
          } catch {
            // The receipt we already have is still correct about the purchase.
          }
        }, 4000)
      }
      await load()
    } catch (err) {
      setError(explain(err))
    } finally {
      setPaying(false)
    }
  }

  /**
   * POST the spot with no payment attached. The server answers 402 with real
   * x402 payment requirements, which is exactly what a paying agent receives
   * before it signs. A 409 means someone took the spot first.
   */
  async function requestPayment(e: React.FormEvent) {
    e.preventDefault()
    if (!quote) return
    setBusy(true)
    setError(null)
    setChallenge(null)
    try {
      const res = await fetch(`${API}/spots/${quote.spot}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ track_uri: track, term, network, buyer: 'demo-ui' }),
      })
      const data = await res.json()
      if (res.status === 402) {
        setChallenge({ status: res.status, body: data })
      } else if (!res.ok) {
        setError(data.error?.message ?? data.message ?? 'Request failed')
        if (tier) await quoteTier(tier, term)
      } else {
        // Only reachable when a payment was attached, which this page cannot do.
        setChallenge({ status: res.status, body: data })
      }
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'request failed')
    } finally {
      setBusy(false)
    }
  }

  const tierObj = playlist?.pricing.tiers.find((t) => t.id === tier) ?? null
  const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

  return (
    <main className="dm" style={{ maxWidth: MAX_W, margin: '0 auto', padding: 'clamp(56px,8vw,110px) clamp(18px,3vw,40px)', color: INK }}>
      <UIStyles />
      <style>{CSS}</style>

      {/*
        Not "Pitch402" — the page above already said that. This is the working
        half, and it should announce itself as the thing that actually charges.
      */}
      <header style={{ marginBottom: 24 }}>
        <Eyebrow dash>Live console · real USDC on Base Sepolia</Eyebrow>
        <h2 style={{ margin: '16px 0 0', fontSize: 'clamp(28px,4vw,54px)', lineHeight: 1, letterSpacing: '-0.045em', fontWeight: 800, textTransform: 'uppercase' }}>
          Pitch a track
        </h2>
        <p style={{ margin: '16px 0 0', fontSize: 16, lineHeight: 1.6, color: MUTED_2, maxWidth: '42em' }}>
          The same API an agent calls, with a browser wallet in front of it. You pay USDC over x402 for a refundable review of a
          numbered spot. The money waits in an onchain escrow: the curator is paid only if the track lands on their playlist within
          72 hours. Otherwise it comes back to you.
        </p>
      </header>

      <StatGrid>
        <Stat label="Cycle" value={playlist ? `#${playlist.cycle}` : '…'} />
        <Stat label="Sold" value={playlist ? playlist.spots_sold : '…'} unit={playlist ? `of ${playlist.spots_per_cycle}` : undefined} />
        <Stat label="Next free spot" value={playlist?.next_free_spot ? `#${playlist.next_free_spot}` : '—'} />
        <Stat label="Next spot price" value={quote ? quote.price.amount : '—'} unit={quote ? 'USDC' : undefined} />
      </StatGrid>

      <form onSubmit={buyWithWallet} className="dm-checkout" style={{ marginTop: 8 }}>
        {/* ── left: what you are buying ─────────────────────────────── */}
        <Panel style={{ display: 'grid', gap: 26, alignContent: 'start' }}>
          <Step n="01" title="Your track">
            <Field label="Spotify track URL">
              <input className="ui-input" value={track} onChange={(e) => setTrack(e.target.value)} style={{ ...inputStyle, fontFamily: 'inherit' }} required />
            </Field>
            {trackInfo && (
              <a
                href={trackInfo.url}
                target="_blank"
                rel="noreferrer"
                className="ui-card"
                style={{ display: 'flex', gap: 14, alignItems: 'center', padding: 12, marginTop: 10, border: `1px solid ${LINE}`, borderRadius: 3, background: BG, color: INK, textDecoration: 'none' }}
              >
                <Art src={trackInfo.album_image} size={56} />
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 17, fontWeight: 700, letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: 8 }}>
                    {trackInfo.name}
                    {trackInfo.explicit && <Chip>E</Chip>}
                  </div>
                  <div style={{ color: MUTED_2, marginTop: 2 }}>{trackInfo.artist}</div>
                  <div style={{ font: `11px ${MONO}`, color: MUTED, marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {trackInfo.album} · {mmss(trackInfo.duration_ms)}
                  </div>
                </div>
              </a>
            )}
            {!trackInfo && trackBusy && <p style={{ ...fine, marginTop: 10 }}>Looking up the track…</p>}
            {trackErr && <Notice tone="bad">{trackErr}</Notice>}
          </Step>

          {/*
            Four prices, not a hundred numbers. The buyer chooses what to pay;
            the server decides which slot that buys, so the expensive tiers can
            be skipped without hunting through a grid for a free cheap one.
          */}
          <Step n="02" title="Pick a price" hint="You pick the price. You get the next open slot in that tier.">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 8 }}>
              {(playlist?.pricing.tiers ?? []).map((t) => {
                const left = playlist ? remainingIn(t, playlist) : 0
                const c = tierColors(t.id)
                const on = tier === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTier(t.id)}
                    disabled={left === 0}
                    className={`dm-tier ${on ? 'on' : ''}`}
                    aria-pressed={on}
                    title={`${t.label} — spots ${t.from}-${t.to}`}
                  >
                    <span style={{ background: c.bg, color: c.fg, padding: '7px 10px', display: 'flex', justifyContent: 'space-between', font: `10px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                      <b>{t.label}</b>
                      <span>{t.from === t.to ? `#${t.from}` : `${t.from}–${t.to}`}</span>
                    </span>
                    <span style={{ padding: '12px 10px 10px', display: 'block' }}>
                      <span style={{ fontSize: 30, fontWeight: 800, letterSpacing: '-0.05em', lineHeight: 0.9 }}>{t.price}</span>
                      <span style={{ font: `11px ${MONO}`, color: MUTED, marginLeft: 6 }}>USDC</span>
                      <span style={{ display: 'block', font: `10px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase', color: left === 0 ? BAD : on ? ACCENT : MUTED, marginTop: 10 }}>
                        {left === 0 ? 'Sold out' : `${left} of ${t.to - t.from + 1} left`}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
          </Step>

          <Step n="03" title="Term and network">
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 12 }}>
              <Field label="Term">
                <select className="ui-input" value={term} onChange={(e) => setTerm(e.target.value)} style={inputStyle}>
                  {Object.entries(playlist?.pricing.term_multipliers ?? { cycle: 1 }).map(([t, m]) => (
                    <option key={t} value={t}>
                      {t} · {m}x price
                    </option>
                  ))}
                </select>
              </Field>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                <span style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Pay on</span>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(playlist?.payment.networks ?? []).map((n) => (
                    <button
                      key={n.network}
                      type="button"
                      onClick={() => setNetwork(n.network)}
                      className={`dm-net ${network === n.network ? 'on' : ''}`}
                      aria-pressed={network === n.network}
                      title={`${n.name} · ${n.chain}`}
                    >
                      {n.name}
                      <small>{n.settlement === 'live' ? 'settles live' : 'no facilitator'}</small>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </Step>
        </Panel>

        {/* ── right: the order, and the button that charges ─────────── */}
        <Panel style={{ position: 'sticky', top: 16, alignSelf: 'start', display: 'grid', gap: 18 }}>
          <Eyebrow>Your order</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Slot</div>
              <div style={{ fontSize: 56, fontWeight: 800, letterSpacing: '-0.06em', lineHeight: 0.85, marginTop: 8 }}>
                {tierFull ? '—' : quote ? `#${quote.spot}` : quoting ? '…' : '—'}
              </div>
            </div>
            <div style={{ textAlign: 'right' }}>
              <div style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Total</div>
              <div style={{ font: `30px ${MONO}`, letterSpacing: '-0.03em', marginTop: 8 }}>{amount ?? '—'}</div>
              <div style={{ font: `11px ${MONO}`, color: MUTED }}>USDC</div>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {tierObj && (
              <Chip bg={tierColors(tierObj.id).bg} fg={tierColors(tierObj.id).fg}>
                {tierObj.label}
              </Chip>
            )}
            <Chip>{term}</Chip>
            <Chip>{playlist?.payment.networks.find((n) => n.network === network)?.name ?? network}</Chip>
            <Chip>Refundable</Chip>
          </div>
          {tierFull && <Notice tone="warn">This tier is full. Pick another price.</Notice>}
          {requoted && <Notice tone="warn">{requoted}</Notice>}

          <button type="submit" className="ui-btn ui-btn--accent" style={{ padding: '16px 20px', fontSize: 15, width: '100%' }} disabled={paying || busy || !canBuy}>
            {tierFull
              ? 'This tier is full'
              : paying
                ? 'Waiting for your wallet…'
                : wallet
                  ? `Buy slot ${quote?.spot ?? ''} — ${selectedTotal}`
                  : `Connect wallet & buy — ${selectedTotal}`}
          </button>

          <div style={{ font: `11px ${MONO}`, lineHeight: 1.7, color: MUTED }}>
            {wallet ? (
              <>
                Paying from <span style={{ color: INK }}>{short(wallet)}</span>
                {balance !== null && <> · {balance} USDC</>}
                {balance !== null && amount !== null && balance < Number(amount) && <span style={{ color: WARN }}> · not enough for this spot</span>}
                <br />
                You sign an authorization, not a transaction: no ETH, no gas.{' '}
                <button type="button" onClick={connectWallet} className="ui-link" style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit' }}>
                  Use another wallet
                </button>
              </>
            ) : hasWallet ? (
              'Needs Base Sepolia USDC. Your wallet asks to switch network, then to sign: no gas, no account, no signup.'
            ) : (
              'No browser wallet found. Install MetaMask, Rabby or Rainbow, or buy headlessly with examples/buy-spot.ts.'
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', borderTop: `1px solid ${LINE}`, paddingTop: 16 }}>
            <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={() => setShowAgent((v) => !v)} disabled={!canBuy}>
              {showAgent ? 'Hide agent order' : 'Hand this to an agent'}
            </button>
            <button type="button" className="ui-btn ui-btn--ghost ui-btn--sm" onClick={requestPayment} disabled={busy || paying || !canBuy}>
              {busy ? 'Requesting…' : 'Show the raw 402'}
            </button>
          </div>
        </Panel>
      </form>

      {showAgent && (
        <div style={{ marginTop: 8 }}>
          <HandToAgent
            order={{
              base: typeof window === 'undefined' ? '' : window.location.origin,
              playlist: 'demo',
              spot: selected,
              term,
              trackUri: trackInfo?.uri ?? track,
              price: amount ?? '0',
            }}
          />
        </div>
      )}

      {error && <Notice tone="bad">{error}</Notice>}

      {receipt && <ReceiptCard initial={receipt as unknown as ReceiptData} tx={tx} />}

      {challenge && (
        <Panel style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <Eyebrow dash>HTTP {challenge.status} · payment required</Eyebrow>
            <Chip>Nothing was charged</Chip>
          </div>
          <div style={{ marginTop: 14 }}>
            <KV k="Spot">#{challenge.body.spot ?? selected}</KV>
            <KV k="Price">
              {challenge.body.price ? `${challenge.body.price.amount} ${challenge.body.price.currency} (${challenge.body.term ?? term})` : '—'}
            </KV>
            <KV k="Pay to">
              <code style={{ font: `13px ${MONO}`, wordBreak: 'break-all' }}>{challenge.body.payment?.pay_to ?? '—'}</code>
            </KV>
            <KV k="Network">{challenge.body.payment?.selected_network ?? network}</KV>
            <KV k="Settlement">{challenge.body.payment?.settlement ?? '—'}</KV>
          </div>
          {challenge.body.message && <p style={{ ...fine, marginTop: 12 }}>{challenge.body.message}</p>}
          <details style={{ marginTop: 12 }}>
            <summary style={{ ...fine, cursor: 'pointer', letterSpacing: '0.12em', textTransform: 'uppercase' }}>Raw 402 body</summary>
            <pre style={{ margin: '10px 0 0', padding: 14, borderRadius: 3, background: BG, border: `1px solid ${LINE}`, color: MUTED_2, font: `11px ${MONO}`, lineHeight: 1.7, overflowX: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
              {JSON.stringify(challenge.body, null, 2)}
            </pre>
          </details>
        </Panel>
      )}

      <footer style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 28 }}>
        <Eyebrow style={{ marginRight: 8 }}>For agents</Eyebrow>
        {['/agents', '/api/v1/playlists/demo', '/api/v1/playlists/demo/quote?next=1', '/llms.txt', '/.well-known/agent.json'].map((href) => (
          <a key={href} href={href} className="ui-btn ui-btn--ghost ui-btn--sm" style={{ textTransform: 'none', letterSpacing: '0.02em' }}>
            {href}
          </a>
        ))}
      </footer>
    </main>
  )
}

/** How many spots in a band are still free, from the playlist we already hold. */
function remainingIn(tier: Tier, playlist: Playlist): number {
  const taken = new Set(playlist.sold.map((s) => s.spot))
  let free = 0
  for (let spot = tier.from; spot <= Math.min(tier.to, playlist.spots_per_cycle); spot += 1) {
    if (!taken.has(spot)) free += 1
  }
  return free
}

/** A numbered step of the order form, in the landing's eyebrow style. */
function Step({ n, title, hint, children }: { n: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 12 }}>
        <span style={{ font: `11px ${MONO}`, color: ACCENT, letterSpacing: '0.12em' }}>{n}</span>
        <span style={{ fontSize: 19, fontWeight: 800, letterSpacing: '-0.03em' }}>{title}</span>
      </div>
      {children}
      {hint && <p style={{ ...fine, marginTop: 10 }}>{hint}</p>}
    </div>
  )
}

const fine: React.CSSProperties = { margin: 0, font: `11px ${MONO}`, lineHeight: 1.7, color: MUTED }

const CSS = `
.dm-checkout { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(280px, 1fr); gap: 8px; align-items: start; }
@media (max-width: 880px) { .dm-checkout { grid-template-columns: 1fr; } .dm-checkout > :last-child { position: static !important; } }
.dm-tier { display: block; padding: 0; overflow: hidden; text-align: left; font: inherit; color: ${INK}; background: ${BG};
  border: 1px solid ${LINE_2}; border-radius: 3px; cursor: pointer; transition: border-color .15s ease, transform .12s ease; }
.dm-tier:hover:not(:disabled) { border-color: ${INK}; transform: translateY(-2px); }
.dm-tier.on { border-color: ${ACCENT}; box-shadow: 0 0 0 1px ${ACCENT}; }
.dm-tier:disabled { opacity: .4; cursor: not-allowed; }
.dm-net { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; padding: 8px 12px;
  border: 1px solid ${LINE_2}; border-radius: 2px; background: ${BG}; font: inherit; font-size: 14px; font-weight: 600;
  color: ${INK}; cursor: pointer; transition: border-color .15s ease; }
.dm-net small { font: 10px ${MONO}; letter-spacing: .1em; text-transform: uppercase; color: ${MUTED}; font-weight: 400; }
.dm-net:hover { border-color: ${INK}; }
.dm-net.on { border-color: ${ACCENT}; box-shadow: 0 0 0 1px ${ACCENT}; }
.dm-net.on small { color: ${ACCENT}; }
.dm input, .dm select { color-scheme: dark; }
.dm ::placeholder { color: ${DIM}; }
`
