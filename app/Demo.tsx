'use client'

import { useCallback, useEffect, useState } from 'react'
import type { Hex } from 'viem'
import { connect, EXPLORER, explain, injected, payingFetch, settlementTx, usdcBalance, WalletError } from './wallet'
import HandToAgent from './HandToAgent'
import { ACCENT, BAD, BG, DIM, INK, LINE, LINE_2, LINE_3, MAX_W, MONO, MUTED, MUTED_2, OK, PANEL, WARN } from './theme'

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

  return (
    <main className="dm" style={S.page}>
      <style>{CSS}</style>

      {/*
        Not "Pitch402" — the page above already said that. This is the working
        half, and it should announce itself as the thing that actually charges.
      */}
      <header>
        <h1 style={S.h1}>Live console</h1>
        <p style={S.sub}>
          The same API an agent calls, with a browser wallet in front of it. A curator opens a
          100-spot playlist. An artist or agent pays USDC over x402 for a refundable review of a
          numbered spot. The money waits in an onchain escrow: the curator is paid only if the track
          lands on their playlist within 72 hours, otherwise it goes back. Cheaper spots sit lower.
        </p>
      </header>

      <section style={S.stats}>
        <Stat label="Cycle" value={playlist ? `#${playlist.cycle}` : '…'} />
        <Stat label="Sold" value={playlist ? `${playlist.spots_sold} / ${playlist.spots_per_cycle}` : '…'} />
        <Stat label="Next free spot" value={playlist?.next_free_spot ? `#${playlist.next_free_spot}` : '—'} />
        <Stat label="Next spot price" value={quote ? `${quote.price.amount} USDC` : '—'} />
      </section>

      <section style={S.card}>
        <h2 style={S.h2}>Pitch a track</h2>

        <div style={S.netRow}>
          <span style={S.netLabel}>Pay on</span>
          {(playlist?.payment.networks ?? []).map((n) => (
            <button
              key={n.network}
              type="button"
              onClick={() => setNetwork(n.network)}
              className={`net ${network === n.network ? 'on' : ''}`}
              title={`${n.name} · ${n.chain}`}
            >
              {n.name}
              <small>{n.settlement === 'live' ? 'settles live' : 'no facilitator'}</small>
            </button>
          ))}
        </div>

        <form onSubmit={buyWithWallet} style={S.form}>
          <label style={S.label}>
            Spotify track URL
            <input value={track} onChange={(e) => setTrack(e.target.value)} style={S.input} required />
          </label>

          {trackInfo && (
            <a href={trackInfo.url} target="_blank" rel="noreferrer" style={S.trackCard}>
              {trackInfo.album_image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={trackInfo.album_image} alt="" width={56} height={56} style={S.art} />
              ) : (
                <div style={{ ...S.art, ...S.artFallback }}>♪</div>
              )}
              <div style={S.trackMeta}>
                <strong style={S.trackName}>
                  {trackInfo.name}
                  {trackInfo.explicit && <span style={S.explicit}>E</span>}
                </strong>
                <span style={S.trackSub}>{trackInfo.artist}</span>
                <span style={S.trackSub}>
                  {trackInfo.album} · {mmss(trackInfo.duration_ms)}
                </span>
              </div>
            </a>
          )}
          {!trackInfo && trackBusy && <p style={S.fine}>Looking up track…</p>}
          {trackErr && <p style={S.error}>{trackErr}</p>}
          {/*
            Four prices, not a hundred numbers. The buyer chooses what to pay;
            the server decides which slot that buys, so the expensive tiers can
            be skipped without hunting through a grid for a free cheap one.
          */}
          <div style={S.label}>
            Pick a tier
            <div style={S.tiers}>
              {(playlist?.pricing.tiers ?? []).map((t) => {
                const left = playlist ? remainingIn(t, playlist) : 0
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTier(t.id)}
                    disabled={left === 0}
                    className={`tier ${tier === t.id ? 'on' : ''}`}
                    title={`${t.label} — spots ${t.from}-${t.to}`}
                  >
                    <b>{t.label}</b>
                    <span>{t.price} USDC</span>
                    <small>{left === 0 ? 'sold out' : `${left} left of ${t.to - t.from + 1}`}</small>
                  </button>
                )
              })}
            </div>
          </div>

          <p style={S.fine}>You pick the price. We give you the next open slot in that tier.</p>

          <div style={S.row}>
            <div style={{ ...S.label, flex: '2 1 14rem' }}>
              Your slot
              <div style={{ ...S.input, ...S.slot }}>
                {tierFull
                  ? 'This tier is full.'
                  : quoting && !quote
                    ? 'Quoting…'
                    : quote
                      ? `Slot ${quote.spot} · ${quote.price.amount} USDC`
                      : '—'}
              </div>
            </div>
            <label style={{ ...S.label, flex: '1 1 8rem' }}>
              Term
              <select value={term} onChange={(e) => setTerm(e.target.value)} style={S.input}>
                {Object.entries(playlist?.pricing.term_multipliers ?? { cycle: 1 }).map(([t, m]) => (
                  <option key={t} value={t}>
                    {t} ({m}x)
                  </option>
                ))}
              </select>
            </label>
          </div>

          {requoted && <p style={S.notice}>{requoted}</p>}
          <div style={S.actions}>
            <button type="submit" disabled={paying || busy || !canBuy} style={S.button}>
              {tierFull
                ? 'This tier is full'
                : paying
                  ? 'Waiting for your wallet…'
                  : wallet
                    ? `Buy this slot — ${selectedTotal}`
                    : `Connect wallet & buy this slot — ${selectedTotal}`}
            </button>
            <button type="button" onClick={() => setShowAgent((v) => !v)} disabled={!canBuy} style={S.buttonGhost}>
              {showAgent ? 'Hide' : 'Hand this to an agent'}
            </button>
            <button type="button" onClick={requestPayment} disabled={busy || paying || !canBuy} style={S.buttonGhostQuiet}>
              {busy ? 'Requesting…' : 'Raw 402'}
            </button>
          </div>

          {showAgent && (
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
          )}

          {wallet ? (
            <p style={S.fine}>
              Paying from <Code>{`${wallet.slice(0, 6)}…${wallet.slice(-4)}`}</Code>
              {balance !== null && <> · {balance} USDC on Base Sepolia</>}
              {balance !== null && amount !== null && balance < Number(amount) && (
                <span style={S.warn}> — not enough for this spot</span>
              )}
              . You sign an authorization, not a transaction: no ETH, no gas.{' '}
              <button
                type="button"
                onClick={connectWallet}
                style={{ background: 'none', border: 'none', padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' }}
              >
                Use another wallet
              </button>
            </p>
          ) : (
            <p style={S.fine}>
              {hasWallet
                ? 'Needs Base Sepolia USDC. You will be asked to switch network, then to sign — no gas, no account, no signup.'
                : 'No browser wallet detected. Install MetaMask, Rabby or Rainbow, or buy headlessly with examples/buy-spot.ts — no credentials from us either way.'}
            </p>
          )}
        </form>

        {error && <p style={S.error}>{error}</p>}

        {receipt && (
          <div style={S.paid}>
            <strong>Paid — spot {receipt.spot} is in review, USDC held in escrow</strong>
            <dl style={S.dl}>
              <Row k="Amount" v={`${receipt.amount_paid} ${receipt.currency} (${receipt.term})`} />
              <Row k="Track" v={receipt.track ? `${receipt.track.name} — ${receipt.track.artist}` : receipt.track_uri} />
              <Row k="Network" v={receipt.payment.network_name} />
              <Row k="Settled" v={receipt.payment.settled ? 'yes, onchain' : 'confirming…'} />
              <Row k="Status" v={receipt.status_note} />
              {receipt.deadline && (
                <Row k="Deadline" v={`${new Date(receipt.deadline).toLocaleString()} — refunded if not placed by then`} />
              )}
            </dl>
            {tx && (
              <p style={S.fine}>
                <a href={`${EXPLORER}/tx/${tx}`} target="_blank" rel="noreferrer" style={S.txLink}>
                  View the USDC transfer on Basescan ↗
                </a>
                <br />
                <code style={S.txHash}>{tx}</code>
              </p>
            )}
            <p style={S.fine}>
              <a href={receipt.receipt_url} target="_blank" rel="noreferrer">Submission</a>
              {receipt.escrow?.open_tx_url && (
                <>
                  {' · '}
                  <a href={receipt.escrow.open_tx_url} target="_blank" rel="noreferrer">Escrow opened ↗</a>
                </>
              )}
              {receipt.spotify.playlist_url && (
                <>
                  {' · '}
                  <a href={receipt.spotify.playlist_url} target="_blank" rel="noreferrer">Open the playlist</a>
                </>
              )}

            </p>
          </div>
        )}

        {challenge && (
          <div style={S.receipt}>
            <strong>HTTP {challenge.status} — payment required</strong>
            <dl style={S.dl}>
              <Row k="Spot" v={`#${challenge.body.spot ?? selected}`} />
              <Row
                k="Price"
                v={
                  challenge.body.price
                    ? `${challenge.body.price.amount} ${challenge.body.price.currency} (${challenge.body.term ?? term})`
                    : '—'
                }
              />
              <Row k="Pay to" v={challenge.body.payment?.pay_to ?? '—'} />
              <Row k="Network" v={challenge.body.payment?.selected_network ?? network} />
              <Row k="Settlement" v={challenge.body.payment?.settlement ?? '—'} />
            </dl>
            {challenge.body.message && <p style={S.fine}>{challenge.body.message}</p>}
            <details>
              <summary style={S.fine}>Raw 402 body</summary>
              <pre style={S.pre}>{JSON.stringify(challenge.body, null, 2)}</pre>
            </details>
          </div>
        )}
      </section>

      <footer style={S.footer}>
        For agents:{' '}
        {['/agents', '/api/v1/playlists/demo', '/api/v1/playlists/demo/quote?next=1', '/llms.txt', '/.well-known/agent.json'].map(
          (href) => (
            <a key={href} href={href} style={S.link}>
              {href}
            </a>
          ),
        )}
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

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div style={S.stat}>
      <span style={S.statLabel}>{label}</span>
      <span style={S.statValue}>{value}</span>
    </div>
  )
}

function Code({ children }: { children: React.ReactNode }) {
  return <code style={{ background: LINE, borderRadius: 2, padding: '.05rem .3rem', fontFamily: MONO, fontSize: '.85em' }}>{children}</code>
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt style={S.dt}>{k}</dt>
      <dd style={S.dd}>{v}</dd>
    </>
  )
}

const CSS = `
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(3.4rem, 1fr)); gap: .35rem; }
.spot { display:flex; flex-direction:column; align-items:center; gap:.1rem; padding:.4rem .2rem;
  border:1px solid transparent; border-radius:2px; background:${LINE};
  font-family:${MONO}; color:${INK}; }
.spot b { font-size:.8rem; font-weight:500; }
.spot small { font-size:.62rem; opacity:.7; }
.spot { user-select:none; }
.spot.sel { outline:2px solid ${INK}; outline-offset:2px; }
.spot.t10 { background:${INK}; color:${BG}; }
.spot.t5 { background:${ACCENT}; color:#FFFFFF; }
.spot.t3 { background:color-mix(in oklch, ${ACCENT} 36%, ${BG}); color:${INK}; }
.spot.taken, .spot.taken.t10, .spot.taken.t5, .spot.taken.t3 {
  background:transparent; color:${DIM}; border:1px dashed #4A473F;
  text-decoration:line-through; }
.sw { display:inline-block; width:.7rem; height:.7rem; border-radius:2px; vertical-align:middle; }
.sw.t10 { background:${INK}; } .sw.t5 { background:${ACCENT}; }
.sw.t3 { background:color-mix(in oklch, ${ACCENT} 36%, ${BG}); }
.sw.t1 { background:${LINE}; } .sw.taken { background:transparent; border:1px dashed #4A473F; }
.net { display:flex; flex-direction:column; align-items:flex-start; gap:.05rem; padding:.4rem .7rem;
  border:1px solid ${LINE_2}; border-radius:2px; background:transparent; font:inherit; font-size:.82rem;
  color:${INK}; cursor:pointer; transition:border-color .15s ease; }
.net small { font-family:${MONO}; font-size:.62rem; letter-spacing:.08em; text-transform:uppercase; color:${MUTED}; }
.net:hover { border-color:${INK}; }
.net.on { border-color:${ACCENT}; background:color-mix(in oklch, ${ACCENT} 14%, transparent); }
.net.on small { color:${ACCENT}; }
.tier { display:flex; flex-direction:column; align-items:flex-start; gap:.15rem; min-width:7.5rem;
  padding:.65rem .85rem; border:1px solid ${LINE_2}; border-radius:2px; background:transparent;
  font:inherit; color:${INK}; cursor:pointer; text-align:left; transition:border-color .15s ease; }
.tier b { font-size:.95rem; font-weight:700; letter-spacing:-0.02em; }
.tier span { font-family:${MONO}; font-size:.82rem; }
.tier small { font-family:${MONO}; font-size:.6rem; letter-spacing:.08em; text-transform:uppercase; color:${MUTED}; }
.tier:hover:not(:disabled) { border-color:${INK}; }
.tier.on { border-color:${ACCENT}; background:color-mix(in oklch, ${ACCENT} 14%, transparent); }
.tier.on small { color:${ACCENT}; }
.tier:disabled { opacity:.45; cursor:not-allowed; text-decoration:line-through; }
.dm input, .dm select { color-scheme: dark; }
.dm input:focus, .dm select:focus { outline:none; border-color:${ACCENT}; }
.dm ::placeholder { color:${DIM}; }
`

const S: Record<string, React.CSSProperties> = {
  page: { maxWidth: MAX_W, margin: '0 auto', padding: `clamp(56px,8vw,110px) 0`, color: INK },
  h1: { margin: '0 0 .4rem', fontSize: 'clamp(28px,4vw,54px)', lineHeight: 1, letterSpacing: '-0.045em', fontWeight: 800, textTransform: 'uppercase' },
  sub: { margin: '0 0 1.6rem', fontSize: 15, lineHeight: 1.6, color: MUTED, maxWidth: '38em' },
  stats: { display: 'flex', flexWrap: 'wrap', gap: '.5rem', marginBottom: '1.4rem' },
  stat: { flex: '1 1 9rem', border: `1px solid ${LINE}`, borderRadius: 3, padding: '14px 18px', background: PANEL },
  statLabel: { display: 'block', font: `10px ${MONO}`, letterSpacing: '.14em', textTransform: 'uppercase', color: MUTED },
  statValue: { display: 'block', font: `20px ${MONO}`, letterSpacing: '-0.03em', marginTop: 8, color: INK },
  card: { border: `1px solid ${LINE}`, borderRadius: 4, padding: 'clamp(18px,3vw,28px)', background: PANEL, marginBottom: '1.2rem' },
  h2: { margin: '0 0 1rem', fontSize: 'clamp(18px,2vw,24px)', letterSpacing: '-0.035em', fontWeight: 700 },
  form: { display: 'flex', flexDirection: 'column', gap: '.8rem', maxWidth: '46rem' },
  netRow: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '.4rem', marginBottom: '1.1rem' },
  netLabel: { font: `10px ${MONO}`, letterSpacing: '.14em', textTransform: 'uppercase', color: MUTED, marginRight: '.4rem' },
  row: { display: 'flex', flexWrap: 'wrap', gap: '.7rem' },
  label: { display: 'flex', flexDirection: 'column', gap: '.35rem', font: `10px ${MONO}`, letterSpacing: '.14em', textTransform: 'uppercase', color: MUTED },
  input: { padding: '.6rem .7rem', border: `1px solid ${LINE_2}`, borderRadius: 2, fontFamily: 'inherit', fontSize: '.9rem', letterSpacing: 'normal', textTransform: 'none', color: INK, background: BG },
  total: { display: 'flex', alignItems: 'center', fontFamily: MONO, fontSize: '1rem', background: 'transparent', borderColor: LINE },
  slot: { display: 'flex', alignItems: 'center', fontFamily: MONO, fontSize: '1rem', background: 'transparent', borderColor: LINE_2, color: INK },
  tiers: { display: 'flex', flexWrap: 'wrap', gap: '.5rem' },
  notice: { margin: 0, padding: '10px 14px', borderRadius: 3, background: `color-mix(in oklch, ${WARN} 12%, ${BG})`, border: `1px solid color-mix(in oklch, ${WARN} 30%, ${BG})`, color: INK, fontSize: '.85rem' },
  button: { alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 10, padding: '14px 24px', border: 0, borderRadius: 2, background: ACCENT, color: '#FFFFFF', font: 'inherit', fontSize: 15, fontWeight: 700, letterSpacing: '-0.015em', cursor: 'pointer' },
  fine: { margin: 0, font: `11px ${MONO}`, lineHeight: 1.7, color: MUTED },
  actions: { display: 'flex', gap: '.5rem', flexWrap: 'wrap' },
  buttonGhost: { padding: '10px 18px', borderRadius: 2, border: `1px solid ${LINE_2}`, background: 'transparent', color: INK, font: `11px ${MONO}`, letterSpacing: '.1em', textTransform: 'uppercase', cursor: 'pointer' },
  buttonGhostQuiet: { padding: '10px 14px', borderRadius: 2, border: '1px solid transparent', background: 'transparent', color: DIM, font: `11px ${MONO}`, letterSpacing: '.1em', textTransform: 'uppercase', cursor: 'pointer' },
  paid: { marginTop: '1rem', padding: '16px 20px', borderRadius: 3, background: `color-mix(in oklch, ${OK} 10%, ${BG})`, border: `1px solid color-mix(in oklch, ${OK} 30%, ${BG})`, fontSize: '.88rem' },
  warn: { color: WARN, fontWeight: 600 },
  txLink: { color: OK, fontWeight: 600 },
  txHash: { font: `10px ${MONO}`, color: DIM, wordBreak: 'break-all' },
  trackCard: { display: 'flex', gap: '.8rem', alignItems: 'center', padding: '.6rem', borderRadius: 3, border: `1px solid ${LINE}`, background: BG, textDecoration: 'none', color: 'inherit' },
  art: { borderRadius: 2, objectFit: 'cover', flex: '0 0 auto' },
  artFallback: { width: 56, height: 56, display: 'grid', placeItems: 'center', background: LINE, color: DIM, fontSize: '1.4rem' },
  trackMeta: { display: 'flex', flexDirection: 'column', gap: '.14rem', minWidth: 0 },
  trackName: { fontSize: '.92rem', fontWeight: 600, letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '.35rem' },
  trackSub: { font: `11px ${MONO}`, color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  explicit: { font: `9px ${MONO}`, background: LINE_3, color: MUTED, borderRadius: 2, padding: '1px .25rem', lineHeight: 1.5 },
  error: { marginTop: '.9rem', padding: '12px 16px', borderRadius: 3, background: `color-mix(in oklch, ${BAD} 12%, ${BG})`, border: `1px solid color-mix(in oklch, ${BAD} 32%, ${BG})`, color: INK, fontSize: '.88rem' },
  receipt: { marginTop: '1rem', padding: '16px 20px', borderRadius: 3, background: BG, border: `1px solid ${LINE_2}`, fontSize: '.88rem' },
  pre: { margin: '.6rem 0 0', padding: '14px', borderRadius: 3, background: BG, border: `1px solid ${LINE}`, color: MUTED_2, font: `11px ${MONO}`, lineHeight: 1.7, overflowX: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-word' },
  dl: { display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '.25rem .9rem', margin: '.6rem 0' },
  dt: { font: `10px ${MONO}`, letterSpacing: '.1em', textTransform: 'uppercase', color: MUTED },
  dd: { margin: 0, wordBreak: 'break-all', fontSize: '.85rem' },
  legendRow: { display: 'flex', flexWrap: 'wrap', gap: '.6rem', alignItems: 'baseline', justifyContent: 'space-between' },
  legend: { display: 'flex', flexWrap: 'wrap', gap: '1rem', font: `10px ${MONO}`, letterSpacing: '.12em', textTransform: 'uppercase', color: MUTED, marginBottom: '.9rem' },
  legendItem: { display: 'inline-flex', alignItems: 'center', gap: '.4rem' },
  footer: { display: 'flex', flexWrap: 'wrap', gap: '1.2rem', font: `11px ${MONO}`, letterSpacing: '.1em', textTransform: 'uppercase', color: DIM },
  link: { color: INK },
}
