'use client'

import { useCallback, useEffect, useState } from 'react'
import type { Hex } from 'viem'
import { EXPLORER, connect, ethBalance, explain, injected, payingFetch, sendFundingSwap, settlementTx, usdcBalance, WalletError, type FundingTx } from './wallet'
import HandToAgent from './HandToAgent'
import MySubmissions from './MySubmissions'
import ReceiptCard, { type ReceiptData } from './ReceiptCard'
import { MAX_W } from './theme'
import {
  ACCENT,
  Art,
  BG,
  Chip,
  DIM,
  Eyebrow,
  Field,
  INK,
  KV,
  LINE,
  LINE_2,
  ListingFacts,
  MONO,
  MUTED,
  MUTED_2,
  Notice,
  Panel,
  Stat,
  StatGrid,
  TrustFacts,
  UIStyles,
  WARN,
  inputStyle,
  type CuratorTrust,
  type Listing,
} from './ui'

type Playlist = Listing & {
  id: string
  name: string
  cycle: number
  status: string
  review_slots_per_cycle?: number
  slots_remaining?: number
  /** v2 names, still served */
  spots_per_cycle: number
  spots_remaining: number
  curator_trust?: CuratorTrust
  /** true while the curator is paused for upheld complaints; buying is refused */
  suspended?: boolean
  pricing: { review_price: string; amount?: string; currency: string; note: string }
  review?: { window_hours: number; note: string }
  payment: { default_network: string; networks: NetworkInfo[] }
  ai_policy?: { policy: string; note: string }
}

/** `payment.funding` from a quote with `pay_with=ETH` (docs/UNISWAP.md). */
type Funding = {
  available: boolean
  needed?: boolean
  reason?: string
  usdc_out_atomic?: string
  amount_in?: { formatted: string; symbol: string }
  transaction?: FundingTx
}

/** 0.000647958… → 0.00065: enough digits to read, not a price promise. */
function ethShort(v: string): string {
  const n = Number(v)
  return Number.isFinite(n) ? n.toPrecision(2) : v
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
  price: { amount: string; amount_atomic: string }
  review?: { payout_on_decision?: { curator: string; platform_fee: string; fee_bps: number } }
  next_action: { method: string; url: string }
}

/**
 * What a POST without payment answers with: HTTP 402 carrying the x402
 * requirements an agent needs in order to pay. Nothing is bought here; the
 * button shows the challenge rather than pretending to settle.
 */
type Challenge = {
  status: number
  body: {
    error?: string
    message?: string
    spot?: number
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

const AI_USAGE = [
  { id: 'none', label: 'None: made by people' },
  { id: 'assisted', label: 'Assisted: AI helped' },
  { id: 'generated', label: 'Generated: made by AI' },
]

function mmss(ms: number): string {
  const total = Math.round(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/**
 * The working half of the page: pay for one review of one track. Every review
 * slot costs the same and its number is an id, so there is no slot to pick.
 */
export default function Demo() {
  const [playlist, setPlaylist] = useState<Playlist | null>(null)
  const [quote, setQuote] = useState<Quote | null>(null)
  const [full, setFull] = useState(false)
  const [track, setTrack] = useState('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')
  const [aiUsage, setAiUsage] = useState('none')
  const [quoting, setQuoting] = useState(false)
  const [requoted, setRequoted] = useState<string | null>(null)
  const [network, setNetwork] = useState('base-sepolia')
  const [challenge, setChallenge] = useState<Challenge | null>(null)
  const [trackInfo, setTrackInfo] = useState<TrackInfo | null>(null)
  const [trackErr, setTrackErr] = useState<string | null>(null)
  const [trackBusy, setTrackBusy] = useState(false)
  const [wallet, setWallet] = useState<Hex | null>(null)
  const [balance, setBalance] = useState<number | null>(null)
  const [receipt, setReceipt] = useState<ReceiptData | null>(null)
  const [paying, setPaying] = useState(false)
  const [showAgent, setShowAgent] = useState(false)
  const [tx, setTx] = useState<string | null>(null)
  /** USDC, or ETH swapped into exactly the price in USDC on Uniswap before the usual x402 payment. */
  const [payWith, setPayWith] = useState<'USDC' | 'ETH'>('USDC')
  const [funding, setFunding] = useState<Funding | null>(null)
  const [eth, setEth] = useState<number | null>(null)
  const [swapping, setSwapping] = useState(false)
  const [swapTx, setSwapTx] = useState<string | null>(null)
  /** Bumped after each purchase so "Your submissions" reloads. */
  const [paidCount, setPaidCount] = useState(0)
  const hasWallet = typeof window !== 'undefined' && injected() !== null
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const p = await fetch(API).then((r) => r.json())
    setPlaylist(p)
    return p as Playlist
  }, [])

  /**
   * Ask the server for the next free review slot and its price. The amount on
   * the button is always the server's answer, so what the buyer reads is what
   * a POST would charge.
   */
  const requote = useCallback(async (): Promise<Quote | null> => {
    setQuoting(true)
    try {
      const res = await fetch(`${API}/quote?next=1`)
      const data = await res.json()
      if (!res.ok) {
        setQuote(null)
        setFull(data.reason === 'cycle_full')
        return null
      }
      setQuote(data)
      setFull(false)
      return data as Quote
    } catch {
      setQuote(null)
      return null
    } finally {
      setQuoting(false)
    }
  }, [])

  useEffect(() => {
    void load()
    void requote()
  }, [load, requote])

  /**
   * Resolve whatever is in the track box against the Spotify catalog so the
   * buyer sees the song before paying for its review. Debounced, and cancelled
   * on every keystroke so a slow lookup cannot overwrite a newer one.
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
          setTrackErr(data.reason === 'cycle_full' ? null : (data.error?.message ?? 'Could not resolve that track'))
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

  const amount = quote?.price.amount ?? null
  const selectedTotal = amount ? `${amount} USDC` : '—'
  const suspended = playlist?.suspended === true
  const canBuy = quote !== null && !full && !quoting && !suspended
  const policy = playlist?.ai_policy
  const policyBlocks =
    policy?.policy === 'no_ai' ? aiUsage !== 'none' : policy?.policy === 'no_generated' ? aiUsage === 'generated' : false
  const windowHours = playlist?.review?.window_hours ?? 72
  const split = quote?.review?.payout_on_decision
  const slotsLeft = playlist?.slots_remaining ?? playlist?.spots_remaining
  const slotsPerCycle = playlist?.review_slots_per_cycle ?? playlist?.spots_per_cycle

  /** The swap the server would hand this wallet for this review, from the quote's `pay_with=ETH`. */
  const fundingFor = useCallback(async (address: Hex): Promise<Funding | null> => {
    const res = await fetch(`${API}/quote?next=1&pay_with=ETH&payer=${address}`)
    const data = await res.json().catch(() => null)
    return (data?.payment?.funding as Funding | undefined) ?? null
  }, [])

  // Show what paying with ETH would cost this wallet before anything is sent.
  useEffect(() => {
    if (payWith !== 'ETH' || !wallet) {
      setFunding(null)
      return
    }
    let cancelled = false
    void fundingFor(wallet).then((f) => {
      if (!cancelled) setFunding(f)
    })
    void ethBalance(wallet).then((b) => {
      if (!cancelled) setEth(b)
    })
    return () => {
      cancelled = true
    }
  }, [payWith, wallet, balance, fundingFor])

  async function connectWallet() {
    setError(null)
    try {
      const address = await connect()
      setWallet(address)
      setBalance(await usdcBalance(address))
      setEth(await ethBalance(address))
    } catch (err) {
      setError(err instanceof WalletError ? err.message : explain(err))
    }
  }

  /**
   * Buy the review for real: POST, get 402, sign the EIP-3009 authorization in
   * the wallet, retry with the payment attached. Same protocol an agent
   * speaks; the only difference is that a person approves the signature.
   */
  async function buyWithWallet(e: React.FormEvent) {
    e.preventDefault()
    if (!wallet) return connectWallet()
    if (!quote) return
    setPaying(true)
    setError(null)
    setChallenge(null)
    setReceipt(null)
    setTx(null)
    setSwapTx(null)
    setRequoted(null)
    try {
      /*
        The card may be stale: the curator can change their price between load
        and click. Re-quote first and charge only if the price on screen still
        holds. Any free slot will do; they all cost the same.
      */
      const fresh = await requote()
      if (!fresh) {
        setRequoted('Every review slot in this cycle is taken. Nothing was charged.')
        return
      }
      if (fresh.price.amount !== quote.price.amount) {
        setRequoted(`The curator changed the review price to ${fresh.price.amount} USDC. Nothing was charged.`)
        return
      }

      /*
        Pay with ETH: ask for a fresh swap (quotes go stale within a minute),
        send it from this wallet, wait for it, then sign the USDC payment as
        usual. Choosing ETH always swaps the whole price, whatever USDC the wallet holds.
      */
      let swapHash: string | null = null
      if (payWith === 'ETH') {
        const plan = await fundingFor(wallet)
        if (!plan?.available) {
          setError(`Paying with ETH is unavailable right now${plan?.reason ? ` (${plan.reason})` : ''}. Nothing was charged.`)
          return
        }
        if (plan.needed && plan.transaction) {
          setSwapping(true)
          try {
            swapHash = await sendFundingSwap(wallet, plan.transaction)
            setSwapTx(swapHash)
          } finally {
            setSwapping(false)
          }
          setBalance(await usdcBalance(wallet))
          setEth(await ethBalance(wallet))
        }
      }

      const res = await payingFetch(wallet, fresh.price.amount)(`${API}/spots/${fresh.spot}?network=base-sepolia`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ track_uri: track, ai_usage: aiUsage, buyer: wallet }),
      })
      const data = await res.json()
      if (!res.ok) {
        // Lost the slot inside the request, or the AI policy refused it: unpaid.
        setError(data.error?.message ?? data.message ?? 'Buy failed')
        await requote()
      } else {
        setReceipt(data)
        setPaidCount((n) => n + 1)
        // Settlement runs after the response, so the hash is in this header and
        // the receipt's own `settled` flag is still false at this instant.
        setTx(settlementTx(res))
        setBalance(await usdcBalance(wallet))

        // Re-read the receipt once settlement has had a moment to land, so the
        // panel ends up showing what the server recorded.
        setTimeout(async () => {
          try {
            const again = await fetch(data.receipt_url).then((r) => (r.ok ? r.json() : null))
            if (again) {
              setReceipt(again)
              if (again.payment?.transaction) setTx(again.payment.transaction)
            }
            // Paid with ETH: tell the server which swap funded this payment, so the
            // receipt shows it. The server checks it onchain (lib/funding.ts). It
            // needs the settled payer, so retry briefly while settlement lands.
            if (swapHash) {
              for (let attempt = 0; attempt < 6; attempt++) {
                const res = await fetch(`${data.receipt_url}/funding`, {
                  method: 'POST',
                  headers: { 'content-type': 'application/json' },
                  body: JSON.stringify({ tx_hash: swapHash }),
                })
                if (res.ok) {
                  setReceipt(await res.json())
                  break
                }
                const err = await res.json().catch(() => null)
                if (err?.error?.code !== 'payment_not_settled' && err?.error?.code !== 'swap_not_found') break
                await new Promise((r) => setTimeout(r, 3000))
              }
            }
          } catch {
            // The receipt we already have is still correct about the purchase.
          }
        }, 4000)
      }
      await load()
      await requote()
    } catch (err) {
      setError(explain(err))
    } finally {
      setPaying(false)
    }
  }

  /**
   * POST the review with no payment attached. The server answers 402 with real
   * x402 payment requirements, which is exactly what a paying agent receives
   * before it signs. A 400 means the AI policy refused it before any payment.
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
        body: JSON.stringify({ track_uri: track, ai_usage: aiUsage, network, buyer: 'demo-ui' }),
      })
      const data = await res.json()
      if (res.status === 402) {
        setChallenge({ status: res.status, body: data })
      } else if (!res.ok) {
        setError(data.error?.message ?? data.message ?? 'Request failed')
        await requote()
      } else {
        // Only reachable when a payment was attached, which this button cannot do.
        setChallenge({ status: res.status, body: data })
      }
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'request failed')
    } finally {
      setBusy(false)
    }
  }

  const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

  return (
    <main className="dm" style={{ maxWidth: MAX_W, margin: '0 auto', padding: 'clamp(56px,8vw,110px) clamp(18px,3vw,40px)', color: INK }}>
      <UIStyles />
      <style>{CSS}</style>

      <header style={{ marginBottom: 24 }}>
        <Eyebrow dash>Pitch portal · real USDC on Base Sepolia</Eyebrow>
        <h2 style={{ margin: '16px 0 0', fontSize: 'clamp(28px,4vw,54px)', lineHeight: 1, letterSpacing: '-0.045em', fontWeight: 800, textTransform: 'uppercase' }}>
          Pay for a review
        </h2>
        <p style={{ margin: '16px 0 0', fontSize: 16, lineHeight: 1.6, color: MUTED_2, maxWidth: '42em' }}>
          The same API an agent calls, with a browser wallet in front of it. You pay USDC over x402 for a review, and the money
          waits in an onchain escrow. Within {windowHours} hours the curator accepts, and the track is added to their own Spotify
          playlist, or declines with written feedback. They are paid the same either way. No decision in time, or a pass, refunds
          you in full.
        </p>
      </header>

      <StatGrid>
        <Stat label="Review price" value={amount ?? playlist?.pricing.review_price ?? '…'} unit="USDC" />
        <Stat label="Review slots left" value={slotsLeft ?? '…'} unit={slotsPerCycle ? `of ${slotsPerCycle}` : undefined} tone={slotsLeft === 0 ? 'bad' : undefined} />
        <Stat label="Decision within" value={windowHours} unit="hours" />
        <Stat label="Cycle" value={playlist ? `#${playlist.cycle}` : '…'} />
      </StatGrid>

      {playlist && (
        <Panel style={{ marginTop: 8, display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))', gap: 20 }}>
          <div>
            <Eyebrow>The playlist · {playlist.name}</Eyebrow>
            <div style={{ marginTop: 12 }}>
              <ListingFacts listing={playlist} />
            </div>
          </div>
          {playlist.curator_trust && (
            <div>
              <Eyebrow>The curator&rsquo;s record</Eyebrow>
              <div style={{ marginTop: 12 }}>
                <TrustFacts trust={playlist.curator_trust} />
              </div>
            </div>
          )}
        </Panel>
      )}
      {suspended && (
        <Notice tone="bad">
          <b>This curator is paused.</b> Too many complaints about their reviews were upheld recently, so new reviews cannot be bought
          until the pause ends. Nothing can be charged.
        </Notice>
      )}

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

          <Step n="02" title="AI use" hint={policy ? `This playlist: ${policy.note}` : undefined}>
            <Field label="How was the track made?">
              <select className="ui-input" value={aiUsage} onChange={(e) => setAiUsage(e.target.value)} style={inputStyle}>
                {AI_USAGE.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.label}
                  </option>
                ))}
              </select>
            </Field>
            {policyBlocks && <Notice tone="warn">This curator does not review tracks made this way. The API refuses it before any payment.</Notice>}
          </Step>

          <Step n="03" title="Network">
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
          </Step>

          <Step
            n="04"
            title="Pay with"
            hint={
              payWith === 'ETH'
                ? 'You pay in ETH. Your wallet does two steps: it confirms a Uniswap swap of ETH into the review price (gas in ETH), then signs the payment. The curator’s price, the escrow and any refund stay in USDC.'
                : 'You pay in USDC on Base Sepolia. Your wallet signs once: no ETH, no gas.'
            }
          >
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {(['USDC', 'ETH'] as const).map((t) => (
                <button key={t} type="button" onClick={() => setPayWith(t)} className={`dm-net ${payWith === t ? 'on' : ''}`} aria-pressed={payWith === t}>
                  {t}
                  <small>{t === 'USDC' ? 'pay directly' : 'swapped on Uniswap'}</small>
                </button>
              ))}
            </div>
          </Step>
        </Panel>

        {/* ── right: the order, and the button that charges ─────────── */}
        <Panel style={{ position: 'sticky', top: 16, alignSelf: 'start', display: 'grid', gap: 18 }}>
          <Eyebrow>Your review</Eyebrow>
          <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <div style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Price</div>
              <div style={{ font: `40px ${MONO}`, letterSpacing: '-0.04em', lineHeight: 0.9, marginTop: 8 }}>{full ? '—' : (amount ?? (quoting ? '…' : '—'))}</div>
              <div style={{ font: `11px ${MONO}`, color: MUTED, marginTop: 4 }}>USDC · one review</div>
            </div>
            {split && (
              <div style={{ textAlign: 'right', font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>
                Curator gets {split.curator}
                <br />
                on accept or decline
                <br />
                {split.fee_bps / 100}% platform fee
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {quote && <Chip>Review slot {quote.spot}</Chip>}
            <Chip>{playlist?.payment.networks.find((n) => n.network === network)?.name ?? network}</Chip>
            <Chip>AI: {aiUsage}</Chip>
            {payWith === 'ETH' && <Chip>Pay with ETH · Uniswap</Chip>}
            <Chip>Refunded if no decision</Chip>
          </div>
          {suspended && <Notice tone="bad">This curator is paused. Paying is turned off.</Notice>}
          {full && <Notice tone="warn">Every review slot in this cycle is taken. The next cycle&rsquo;s waitlist is free to join through the API.</Notice>}
          {requoted && <Notice tone="warn">{requoted}</Notice>}

          <button type="submit" className="ui-btn ui-btn--accent" style={{ padding: '16px 20px', fontSize: 15, width: '100%' }} disabled={paying || busy || !canBuy || policyBlocks}>
            {suspended
              ? 'This curator is paused'
              : full
                ? 'No review slots left'
                : swapping
                  ? 'Swapping ETH on Uniswap…'
                  : paying
                    ? 'Waiting for your wallet…'
                    : !wallet
                      ? payWith === 'ETH'
                        ? `Connect wallet & pay in ETH — ${selectedTotal}`
                        : `Connect wallet & pay — ${selectedTotal}`
                      : payWith === 'ETH' && funding?.needed && funding.amount_in
                        ? `Swap ${ethShort(funding.amount_in.formatted)} ETH, then pay — ${selectedTotal}`
                        : `Pay for a review — ${selectedTotal}`}
          </button>

          <div style={{ font: `11px ${MONO}`, lineHeight: 1.7, color: MUTED }}>
            {wallet ? (
              <>
                Paying from <span style={{ color: INK }}>{short(wallet)}</span>
                {payWith === 'USDC' && balance !== null && <> · {balance} USDC</>}
                {payWith === 'ETH' && eth !== null && <> · {ethShort(String(eth))} ETH</>}
                {payWith === 'USDC' && balance !== null && amount !== null && balance < Number(amount) && <span style={{ color: WARN }}> · not enough for this review</span>}
                <br />
                {payWith === 'ETH' ? (
                  funding === null ? (
                    'Checking the Uniswap quote…'
                  ) : !funding.available ? (
                    <span style={{ color: WARN }}>Paying with ETH is unavailable right now.</span>
                  ) : (
                    <>
                      You pay about {ethShort(funding.amount_in?.formatted ?? '0')} ETH (testnet price): your wallet confirms the Uniswap swap into {Number(funding.usdc_out_atomic) / 1e6} USDC, then signs the payment.{' '}
                    </>
                  )
                ) : (
                  'You sign an authorization, not a transaction: no ETH, no gas. '
                )}
                {swapTx && (
                  <>
                    <a className="ui-link" href={`${EXPLORER}/tx/${swapTx}`} target="_blank" rel="noopener noreferrer">
                      Uniswap swap ↗
                    </a>{' '}
                  </>
                )}
                <button type="button" onClick={connectWallet} className="ui-link" style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', font: 'inherit' }}>
                  Use another wallet
                </button>
              </>
            ) : hasWallet ? (
              payWith === 'ETH'
                ? 'Needs Base Sepolia ETH. Your wallet asks to switch network, confirm the Uniswap swap, then sign. No account, no signup.'
                : 'Needs Base Sepolia USDC. Your wallet asks to switch network, then to sign: no gas, no account, no signup.'
            ) : (
              'No browser wallet found. Install MetaMask, Rabby or Rainbow, or pay headlessly with agent/buy-spot.ts.'
            )}
          </div>
          <p style={{ ...fine }}>Paying buys a decision with feedback, not a placement, and never promises streams.</p>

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
              slot: quote?.spot,
              trackUri: trackInfo?.uri ?? track,
              price: amount ?? '0',
              aiUsage,
            }}
          />
        </div>
      )}

      {error && <Notice tone="bad">{error}</Notice>}

      <div id="receipt" style={{ scrollMarginTop: 16 }}>
        {receipt && <ReceiptCard key={receipt.submission_id} initial={receipt} tx={tx} wallet={wallet} />}
      </div>

      <MySubmissions
        wallet={wallet}
        refreshKey={paidCount}
        onOpen={(r) => {
          setReceipt(r)
          setTx(r.payment?.transaction ?? null)
          setChallenge(null)
          requestAnimationFrame(() => document.getElementById('receipt')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
        }}
      />

      {challenge && (
        <Panel style={{ marginTop: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <Eyebrow dash>HTTP {challenge.status} · payment required</Eyebrow>
            <Chip>Nothing was charged</Chip>
          </div>
          <div style={{ marginTop: 14 }}>
            <KV k="Review slot">#{challenge.body.spot ?? quote?.spot ?? '—'}</KV>
            <KV k="Price">{challenge.body.price ? `${challenge.body.price.amount} ${challenge.body.price.currency} for one review` : '—'}</KV>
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
        {['/agents', '/api/v1/playlists/demo', '/api/v1/playlists/demo/quote?next=1', '/llms.txt', '/skill.md', '/.well-known/agent.json'].map((href) => (
          <a key={href} href={href} className="ui-btn ui-btn--ghost ui-btn--sm" style={{ textTransform: 'none', letterSpacing: '0.02em' }}>
            {href}
          </a>
        ))}
      </footer>
    </main>
  )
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
