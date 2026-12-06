'use client'

/**
 * The landing page, ported from the Claude Design bundle.
 *
 * Everything a visitor counts here comes from the same API an agent reads:
 * the review price, the review slots left this cycle, the playlist's genres,
 * AI policy and vetting, the curator's public record, and the live totals
 * from /api/v1/stats. If a call fails the numbers read "—", or the block is
 * hidden, rather than inventing any.
 *
 * Since v3 the artist pays for a review, not a position: one flat price, and
 * the curator is paid for a decision, accept or decline. Nothing here implies
 * that a slot number is a place on the playlist.
 *
 * The hero's receipt is one real submission (HeroReceipt). The comparison
 * table cites each competitor figure to that competitor's own help page.
 */

import { useEffect, useState } from 'react'
import Image from 'next/image'

import HeroReceipt from './HeroReceipt'
import { ACCENT, BG, DIM, GUTTER, INK, LINE, LINE_2, MAX_W, MONO, MUTED, MUTED_2, PANEL, PANEL_2 } from './theme'
import { UIStyles, usd, type CuratorTrust, type Listing } from './ui'

const API = '/api/v1/playlists/demo'
const STATS = '/api/v1/stats'
const SOURCE = 'https://github.com/yoshiro-mare/pitch402-hackathon'

type Inventory = {
  slotsPerCycle: number
  slotsRemaining: number | null
  cycle: number
  reviewPrice: string | null
  listing: Listing
  trust: CuratorTrust | null
  playlistUrl: string | null
  /** false until the API has answered, so nothing claims a count it does not have */
  known: boolean
}

const UNKNOWN: Inventory = {
  slotsPerCycle: 100,
  slotsRemaining: null,
  cycle: 1,
  reviewPrice: null,
  listing: {},
  trust: null,
  playlistUrl: null,
  known: false,
}

/** GET /api/v1/stats. Only the fields the counters read. */
type Stats = {
  as_of: string
  network: string
  contract_url: string
  reviews: { decided: number }
  usdc: { paid_to_curators: string | number; refunded_to_artists: string | number }
  median_response_hours: number | null
  median_response_minutes?: number | null
}

/** Under an hour, a median in hours rounds to 0, which reads as made up; show minutes instead. */
function medianTile(stats: { median_response_hours: number | null; median_response_minutes?: number | null }) {
  const h = stats.median_response_hours
  const min = stats.median_response_minutes
  if (h === null) return { label: 'Median response', value: '—', unit: undefined }
  if (h < 1 && typeof min === 'number') {
    return min < 1
      ? { label: 'Median response', value: '<1', unit: 'minute' }
      : { label: 'Median response', value: String(min), unit: min === 1 ? 'minute' : 'minutes' }
  }
  return { label: 'Median response', value: String(h), unit: 'hours' }
}

export default function Landing() {
  const [inv, setInv] = useState<Inventory>(UNKNOWN)
  const [stats, setStats] = useState<Stats | null>(null)

  useEffect(() => {
    let cancelled = false
    fetch(API)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return
        setInv({
          slotsPerCycle: d.review_slots_per_cycle ?? d.spots_per_cycle ?? 100,
          slotsRemaining: d.slots_remaining ?? d.spots_remaining ?? null,
          cycle: d.cycle ?? 1,
          reviewPrice: d.pricing?.amount ?? d.pricing?.review_price ?? null,
          listing: { genres: d.genres, ai_policy: d.ai_policy, vetting: d.vetting },
          trust: d.curator_trust ?? null,
          playlistUrl: d.spotify?.playlist_url ?? null,
          known: true,
        })
      })
      .catch(() => {
        // Leave the unknown state. Counts read "—", which is true: we do not know.
      })
    // The live counters show only a real answer. Anything else hides them.
    fetch(STATS)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d) return
        if (typeof d.reviews?.decided === 'number' && d.usdc && typeof d.contract_url === 'string') setStats(d)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [])

  const price = inv.reviewPrice ?? '—'
  const left = inv.slotsRemaining === null ? '—' : String(inv.slotsRemaining).padStart(2, '0')

  return (
    <div style={{ maxWidth: MAX_W, margin: '0 auto', padding: GUTTER }}>
      <UIStyles />
      <style>{CSS}</style>

      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 24,
          padding: '26px 0',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
          <Image src="/pitch402-mark.png" alt="Pitch402" width={28} height={28} style={{ objectFit: 'contain', filter: 'invert(1)' }} />
          <span style={{ fontWeight: 800, fontSize: 16, letterSpacing: '-0.03em' }}>PITCH402</span>
        </div>
        {/*
          The nav has to wrap. As a single non-wrapping row it measured wider
          than a phone's content area and stretched the whole page with it,
          pushing every section off the right edge.
        */}
        <nav style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end', flex: '1 1 auto', minWidth: 0, gap: 'clamp(14px,3vw,28px)', font: `11px ${MONO}`, letterSpacing: '0.12em', textTransform: 'uppercase', color: MUTED }}>
          <a className="lnk" href="#pricing">Pricing</a>
          <a className="lnk" href="#points">Why it&rsquo;s fair</a>
          <a className="lnk" href="#compare">Compare</a>
          <a className="lnk" href="#agents">Agents</a>
          <a className="lnk" href="/curator">Curator sign-in</a>
          <a className="btn-light" href="#portal">Open the Pitch portal</a>
        </nav>
      </header>

      {/* ── hero ───────────────────────────────────────────────────────── */}
      {/*
        Hero spacing is tied to viewport height (vh), not width: on a laptop
        (~1500x780 inner window) the width-based gaps (70px top, 90px under
        the headline) pushed the receipt card and slot tiles below the fold.
        These three gaps now shrink on short screens so headline, copy,
        receipt and tiles fit in the first screen.
      */}
      <section style={{ padding: 'clamp(12px,3.5vh,56px) 0 clamp(22px,5vh,72px)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, font: `11px ${MONO}`, letterSpacing: '0.16em', textTransform: 'uppercase', color: MUTED }}>
          <span style={{ width: 26, height: 1, background: ACCENT }} />
          <span>Pay for a review · x402 · Base Sepolia</span>
        </div>
        {/*
          The headline spans the full page width, two lines, in ink on the
          page background. Its wrapper is a size container, so the type scales
          with the column itself: 5.6cqi puts "PROMOTE IT WITH TRANSPARENCY."
          (17.4em in Archivo 800 at -0.05em tracking, measured from the font
          file) at ~97% of the width. Below ~540px the 30px floor wins and
          the lines may wrap instead of shrinking past legibility.
        */}
        <div style={{ containerType: 'inline-size', marginTop: 'clamp(12px,2.4vh,26px)', color: INK }}>
          <h1 style={{ margin: 0, fontSize: 'max(30px, 5.6cqi)', lineHeight: 0.92, letterSpacing: '-0.05em', fontWeight: 800, textTransform: 'uppercase' }}>
            <span style={{ display: 'block' }}>Get your music heard.</span>
            <span style={{ display: 'block' }}>Promote it with transparency.</span>
          </h1>
        </div>
      </section>
      <section
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit,minmax(330px,1fr))',
          gap: 'clamp(28px,4vw,56px)',
          alignItems: 'start',
          padding: '0 0 clamp(40px,6vw,90px)',
        }}
      >
        <div>
          <p style={{ margin: 0, fontSize: 'clamp(19px,1.9vw,25px)', lineHeight: 1.3, letterSpacing: '-0.02em', fontWeight: 700, color: INK, maxWidth: '26em' }}>
            Pay for a real answer. No answer, your money back.
          </p>
          <p style={{ margin: '16px 0 0', fontSize: 'clamp(15px,1.3vw,17px)', lineHeight: 1.6, color: MUTED_2, maxWidth: '34em' }}>
            Pitch your music to a curator. A good review puts your track on their Spotify playlist. A reject comes with at least 20
            words on why. Silence refunds USDC to your wallet, not credits.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 32 }}>
            <a className="btn-accent" href="#portal">
              Pitch a track{inv.reviewPrice ? ` — ${inv.reviewPrice} USDC per review` : ''}
            </a>
            <a className="btn-ghost" href={SOURCE} target="_blank" rel="noopener noreferrer">
              Read the source
            </a>
          </div>
        </div>

        <div>
          <HeroReceipt />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
            <div style={{ background: 'rgba(11,11,10,0.86)', border: `1px solid ${LINE}`, borderRadius: 3, padding: '16px 20px' }}>
              <div style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Review slots left</div>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, marginTop: 8 }}>
                <span style={{ fontSize: 40, fontWeight: 800, letterSpacing: '-0.05em', lineHeight: 0.85 }}>{left}</span>
                <span style={{ font: `11px ${MONO}`, color: MUTED, paddingBottom: 5 }}>/ {inv.slotsPerCycle} · cycle {inv.cycle}</span>
              </div>
            </div>
            <div style={{ background: 'rgba(11,11,10,0.86)', border: `1px solid ${LINE}`, borderRadius: 3, padding: '16px 20px', textAlign: 'right' }}>
              <div style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Review price</div>
              <div style={{ font: `26px ${MONO}`, letterSpacing: '-0.03em', marginTop: 8 }}>{price} USDC</div>
            </div>
          </div>
        </div>
      </section>

      {/* ── versus: the two differences, readable in five seconds ──────── */}
      <Versus />

      {/* ── the pitch ──────────────────────────────────────────────────── */}
      <section style={{ paddingBottom: 'clamp(36px,5vw,72px)' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap', marginBottom: 20, font: `11px ${MONO}`, letterSpacing: '0.16em', textTransform: 'uppercase', color: MUTED }}>
          <span>The pitch · 2 min</span>
          <span>Why the rail exists</span>
        </div>
        {/*
          A still that links out, not an embed. Nothing from YouTube loads
          until someone asks for it.
        */}
        <a
          className="poster"
          href="https://youtu.be/D22WmXAc1kk"
          target="_blank"
          rel="noopener noreferrer"
          style={{ position: 'relative', display: 'block', aspectRatio: '16/9', border: `1px solid ${LINE}`, borderRadius: 4, overflow: 'hidden', background: PANEL }}
        >
          <Image src="/pitch-thumbnail-v3.jpg" alt="Pitch402 — the pitch" width={1280} height={720} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: 0.72 }} />
          <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(180deg,rgba(11,11,10,0.15) 0%,rgba(11,11,10,0.8) 100%)' }} />
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 74, height: 74, borderRadius: '50%', background: ACCENT, boxShadow: `0 0 36px 6px oklch(0.68 0.17 265 / 0.35)` }}>
              <span style={{ width: 0, height: 0, borderLeft: '20px solid #FFFFFF', borderTop: '13px solid transparent', borderBottom: '13px solid transparent', marginLeft: 5 }} />
            </span>
          </div>
          <span style={{ position: 'absolute', left: 20, bottom: 18, font: `11px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: INK }}>
            Watch the pitch on YouTube
          </span>
        </a>
      </section>


      {/* ── pricing ────────────────────────────────────────────────────── */}
      <section id="pricing" style={{ padding: 'clamp(56px,8vw,110px) 0 clamp(36px,5vw,64px)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(320px,1fr))', gap: 'clamp(28px,4vw,56px)', alignItems: 'center' }}>
          <div>
            <p style={{ margin: 0, fontSize: 'clamp(24px,3.4vw,46px)', lineHeight: 1.1, letterSpacing: '-0.04em', fontWeight: 700, maxWidth: '18em' }}>
              One price per curator, set by them, fixed when you pay.
            </p>
            <p style={{ margin: '22px 0 0', fontSize: 16, lineHeight: 1.6, color: MUTED_2, maxWidth: '34em' }}>
              The curator gets 90% for any decision, yes or no. 10% platform fee, visible onchain.
            </p>
            {/*
              Uniswap sits at both edges of the escrow (docs/UNISWAP.md): a buyer
              choosing ETH gets a swap into the exact USDC price from the quote,
              and a curator can take their share in ETH, swapped in the decision's
              own transaction. Inside the escrow everything stays USDC.
            */}
            <p style={{ margin: '14px 0 0', fontSize: 16, lineHeight: 1.6, color: MUTED_2, maxWidth: '34em' }}>
              {/* Uniswap's mark as a small app icon leading the paragraph: names the integration without competing with the headline. */}
              <Image
                src="/uniswap-logo.png"
                alt="Uniswap"
                width={22}
                height={22}
                style={{ display: 'inline-block', verticalAlign: '-5px', marginRight: 10, borderRadius: 6 }}
              />
              <span style={{ color: INK, fontWeight: 700 }}>Rather pay in ETH?</span> Uniswap swaps it into exactly the price before you pay. Curators can be
              paid in ETH too, swapped on Uniswap in the same transaction as their decision. The fee and refunds stay in USDC.{' '}
              <a className="lnk" href={`${SOURCE}/blob/main/docs/UNISWAP.md`} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline', textDecorationColor: LINE_2, textUnderlineOffset: 3 }}>
                How it works
              </a>
            </p>
          </div>
          <SplitFigure price={inv.reviewPrice} />
        </div>
      </section>

      {/* ── three points ───────────────────────────────────────────────── */}
      <section id="points" style={{ paddingBottom: 'clamp(56px,8vw,110px)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', gap: 12 }}>
          <Point
            n="01"
            title="Money back, not credits."
            body="No decision in 72 hours and the USDC goes back to your wallet. Anyone can trigger the refund onchain; it doesn’t depend on us."
          />
          <Point
            n="02"
            title="A no you can use."
            body="Every decline carries at least 20 words and a fit rating, and their hash is recorded onchain with the payment, so the feedback can’t be edited later."
          />
          <Point
            n="03"
            title="See the real record."
            body="Acceptance rate, response time, how useful artists found the feedback, and whether accepted tracks stayed on the playlist. Every payment links to its transaction."
          />
        </div>

        {stats && <LiveCounters stats={stats} />}
      </section>

      {/* ── live on spotify ────────────────────────────────────────────── */}
      <section style={{ paddingBottom: 'clamp(56px,8vw,110px)' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap', marginBottom: 24 }}>
          <h2 style={{ margin: 0, fontSize: 'clamp(24px,3vw,40px)', lineHeight: 1, letterSpacing: '-0.04em', fontWeight: 800, textTransform: 'uppercase' }}>Live on Spotify</h2>
          <span style={{ font: `11px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Pitch402 Demo Cycle · cycle {inv.cycle}</span>
        </div>
        <a
          href={inv.playlistUrl ?? undefined}
          target="_blank"
          rel="noopener noreferrer"
          style={{ display: 'block', border: `1px solid ${LINE}`, borderRadius: 4, overflow: 'hidden', background: PANEL }}
        >
          <Image src="/demo-playlist.jpg" alt="The Pitch402 Demo Cycle playlist on Spotify" width={1280} height={662} style={{ display: 'block', width: '100%', height: 'auto' }} />
        </a>
        <p style={{ margin: '18px 0 0', font: `12px ${MONO}`, lineHeight: 1.7, color: MUTED, maxWidth: '44em' }}>
          The curator’s own playlist, not a Spotify editorial one. An accepted track is added here the moment the curator says yes. How long it stays is the curator’s choice; Pitch402 only records whether it was kept. Followers is the one audience number the Spotify Web API gives, so no stream counts are shown.
        </p>
      </section>

      {/* ── comparison ─────────────────────────────────────────────────── */}
      <section id="compare" style={{ paddingBottom: 'clamp(56px,8vw,110px)' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap', marginBottom: 24 }}>
          <h2 style={{ margin: 0, fontSize: 'clamp(28px,4vw,54px)', lineHeight: 1, letterSpacing: '-0.045em', fontWeight: 800, textTransform: 'uppercase' }}>How it compares</h2>
          <span style={{ font: `11px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>From each platform&rsquo;s own help pages · as of Dec 2026</span>
        </div>
        <Comparison />
      </section>

      {/* ── agents ─────────────────────────────────────────────────────── */}
      <section id="agents" style={{ paddingBottom: 'clamp(56px,8vw,110px)' }}>
        <WhyAgents />
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', gap: 'clamp(24px,4vw,48px)', alignItems: 'start' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 'clamp(28px,4vw,54px)', lineHeight: 1, letterSpacing: '-0.045em', fontWeight: 800, textTransform: 'uppercase' }}>
              What an agent
              <br />
              does, unaided
            </h2>
            <p style={{ margin: '24px 0 0', fontSize: 'clamp(17px,1.6vw,20px)', lineHeight: 1.4, letterSpacing: '-0.015em', fontWeight: 700, maxWidth: '24em' }}>
              Agents can pitch for you: the same review, as an API paid over x402.
            </p>
            <p style={{ margin: '14px 0 0', fontSize: 15, lineHeight: 1.6, color: MUTED, maxWidth: '32em' }}>
              Three calls, no inbox. The price is agreed before payment, and the receipt proves what the curator decided. The service
              describes itself in{' '}
              <a className="lnk" href="/.well-known/agent.json" style={{ textDecoration: 'underline', textDecorationColor: LINE_2, textUnderlineOffset: 3 }}>
                agent.json
              </a>{' '}
              and{' '}
              <a className="lnk" href="/llms.txt" style={{ textDecoration: 'underline', textDecorationColor: LINE_2, textUnderlineOffset: 3 }}>
                llms.txt
              </a>
              .
            </p>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <Step n="01" title="Ask the price" body="One call returns the review price, the curator’s record, the playlist’s AI policy, and the exact URL to call next." />
            <Step n="02" title="Answer the 402" body="The server demands payment in USDC with signed requirements. The wallet signs the amount it was quoted, and the money waits in escrow. Paying in ETH? Add pay_with=ETH to the quote and it returns a Uniswap swap for exactly the price in USDC." />
            <Step n="03" title="Read the decision" body="Poll the submission: accepted or declined, with feedback whose hash is in the payout transaction. Rate it with one signature. Silence refunds." last />
          </div>
        </div>
      </section>

      {/* ── cta ────────────────────────────────────────────────────────── */}
      <section style={{ position: 'relative', borderRadius: 4, overflow: 'hidden', marginBottom: 'clamp(40px,6vw,80px)', background: PANEL }}>
        <div style={{ position: 'relative', padding: 'clamp(40px,7vw,110px) clamp(24px,4vw,60px)' }}>
          <p style={{ margin: 0, fontSize: 'clamp(26px,3.8vw,52px)', lineHeight: 1.05, letterSpacing: '-0.045em', fontWeight: 700, maxWidth: '20em' }}>
            A fair hearing for every track, with a refund when there isn&rsquo;t one.
          </p>
          {/* What is sold, and why it matters past one artist: the project owner's words, 2026-12-05. */}
          <p style={{ margin: '28px 0 0', fontSize: 'clamp(17px,1.6vw,21px)', lineHeight: 1.45, letterSpacing: '-0.015em', fontWeight: 600, color: INK, maxWidth: '38em' }}>
            We do not sell streams or Spotify&rsquo;s algorithm. We sell a public, machine-payable review.
          </p>
          <p style={{ margin: '12px 0 0', fontSize: 'clamp(15px,1.3vw,18px)', lineHeight: 1.55, color: MUTED_2, maxWidth: '40em' }}>
            The value: a rail that labels, managers, curators and musicians can reuse to promote music on playlists, with transparency and
            efficiency.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 36 }}>
            <a className="btn-light" href="#portal" style={{ padding: '16px 26px', fontSize: 15, fontWeight: 700, letterSpacing: '-0.015em' }}>
              Open the Pitch portal
            </a>
            <a className="btn-ghost" href={SOURCE} target="_blank" rel="noopener noreferrer" style={{ borderColor: DIM }}>
              Read the source
            </a>
          </div>
        </div>
      </section>

      <footer style={{ borderTop: `1px solid ${LINE}`, padding: '26px 0 46px', display: 'flex', flexWrap: 'wrap', gap: 18, alignItems: 'center', justifyContent: 'space-between', font: `11px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase', color: DIM }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Image src="/pitch402-mark.png" alt="" width={18} height={18} style={{ objectFit: 'contain', filter: 'invert(1)' }} />
          <span>Pitch402 — testnets only, Base Sepolia settles live · curator-owned playlists, never editorial · no promised streams</span>
        </div>
        <div style={{ display: 'flex', gap: 20 }}>
          <a className="lnk" href="https://x402.org" target="_blank" rel="noopener noreferrer">x402.org</a>
          <a className="lnk" href="/llms.txt">llms.txt</a>
          <a className="lnk" href="/curator">curators</a>
          <a className="lnk" href={SOURCE} target="_blank" rel="noopener noreferrer">github</a>
        </div>
      </footer>
    </div>
  )
}

/* ── pieces ───────────────────────────────────────────────────────────── */

/**
 * The two differences a visitor should get before scrolling: what you get back
 * when nobody answers, and what the curator keeps. Only Groover publishes its
 * split (€1 of a €2 pitch); SubmitHub does not, so it is never given a number.
 * Sources are in the comparison table below.
 */
function Versus() {
  const rows: { q: string; them: string; themNote: string; us: string; usNote: string }[] = [
    {
      q: 'Nobody answers',
      them: 'Credits',
      themNote: 'refunded as site credit, spendable only there',
      us: 'USDC',
      usNote: 'back to your wallet; anyone can trigger it onchain',
    },
    {
      q: 'Curator keeps',
      them: '~50%',
      themNote: 'Groover: €1 of a €2 pitch. SubmitHub doesn’t publish its split',
      us: '90%',
      usNote: 'for a yes or a no, fixed onchain',
    },
  ]
  const label: React.CSSProperties = { font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }
  const big: React.CSSProperties = { fontSize: 'clamp(30px,4vw,52px)', fontWeight: 800, letterSpacing: '-0.05em', lineHeight: 0.95 }
  return (
    <section aria-label="How Pitch402 differs" style={{ paddingBottom: 'clamp(40px,6vw,80px)' }}>
      <p style={{ margin: '0 0 22px', fontSize: 'clamp(20px,2.4vw,32px)', lineHeight: 1.2, letterSpacing: '-0.035em', fontWeight: 700 }}>
        {/* One claim per line: theirs muted, ours in ink, so "Pitch402" never trails on their line. */}
        <span style={{ display: 'block', color: MUTED }}>SubmitHub and Groover sell feedback and refund credits.</span>
        <span style={{ display: 'block' }}>Pitch402 sells a reply and refunds USDC to your wallet.</span>
      </p>
      <div style={{ border: `1px solid ${LINE}`, borderRadius: 3, background: PANEL, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(110px,0.7fr) 1fr 1fr', borderBottom: `1px solid ${LINE_2}` }}>
          <span style={{ ...label, padding: '12px 16px' }} />
          <span style={{ ...label, padding: '12px 16px' }}>SubmitHub · Groover</span>
          <span style={{ ...label, padding: '12px 16px', color: INK, background: 'oklch(0.68 0.17 265 / 0.1)' }}>Pitch402</span>
        </div>
        {rows.map((r, i) => (
          <div key={r.q} style={{ display: 'grid', gridTemplateColumns: 'minmax(110px,0.7fr) 1fr 1fr', borderTop: i ? `1px solid ${LINE}` : undefined }}>
            <span style={{ padding: '20px 16px', fontSize: 15, fontWeight: 700, letterSpacing: '-0.01em', alignSelf: 'center' }}>{r.q}</span>
            <div style={{ padding: '20px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <span style={{ ...big, color: MUTED }}>{r.them}</span>
              <span style={{ font: `11px ${MONO}`, lineHeight: 1.5, color: MUTED }}>{r.themNote}</span>
            </div>
            <div style={{ padding: '20px 16px', display: 'flex', flexDirection: 'column', gap: 8, background: 'oklch(0.68 0.17 265 / 0.1)' }}>
              <span style={{ ...big, color: ACCENT }}>{r.us}</span>
              <span style={{ font: `11px ${MONO}`, lineHeight: 1.5, color: MUTED_2 }}>{r.usNote}</span>
            </div>
          </div>
        ))}
      </div>
      <a className="lnk" href="#compare" style={{ display: 'inline-block', marginTop: 12, font: `10px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase', color: DIM }}>
        Full comparison with sources ↓
      </a>
    </section>
  )
}

/**
 * For judges and builders: why a review market has to look like this before an
 * agent can use it. Every claim maps to something the API or the contract does.
 */
function WhyAgents() {
  return (
    <div style={{ marginBottom: 'clamp(48px,7vw,90px)' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap', marginBottom: 24 }}>
        <h2 style={{ margin: 0, fontSize: 'clamp(28px,4vw,54px)', lineHeight: 1, letterSpacing: '-0.045em', fontWeight: 800, textTransform: 'uppercase' }}>
          Why agents need this
        </h2>
        <span style={{ font: `11px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Agents hiring people, not just APIs</span>
      </div>
      <p style={{ margin: '0 0 24px', fontSize: 'clamp(17px,1.6vw,20px)', lineHeight: 1.45, letterSpacing: '-0.015em', fontWeight: 600, maxWidth: '40em', color: MUTED_2 }}>
        An agent can already write the pitch and pick the curators. Today it can&rsquo;t pay one: credit marketplaces need an account, a card and an
        inbox, and they ask you to trust their word on what happened. Pitch402 turns a human&rsquo;s judgment into something an agent can buy, check
        and get refunded for, with no person in the loop on the buyer&rsquo;s side.
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(230px,1fr))', gap: 12 }}>
        <Point n="01" title="No account to open." body="Price, payment and receipt are one HTTP exchange: a 402, a signed USDC payment over x402, a JSON receipt. No signup, no card, no credits." />
        <Point n="02" title="Proof of what it bought." body="An agent spending someone else’s money has to show the result. The decision’s hash is in the payout transaction, and the receipt links to it." />
        <Point n="03" title="No trust needed for refunds." body="If the curator stays silent for 72 hours, anyone can trigger the refund on the contract. The agent doesn’t have to ask us." />
        <Point n="04" title="Choose by data." body="Price, genres, AI policy, acceptance rate, response time and how useful artists rated the feedback: one call, so an agent compares curators like it compares APIs." />
      </div>
    </div>
  )
}

function Point({ n, title, body }: { n: string; title: string; body: string }) {
  return (
    <div className="band" style={{ gap: 12, padding: 'clamp(20px,2.4vw,28px)' }}>
      <span style={{ font: `11px ${MONO}`, color: ACCENT, letterSpacing: '0.12em' }}>{n}</span>
      <b style={{ fontSize: 'clamp(20px,2vw,26px)', fontWeight: 800, letterSpacing: '-0.035em', lineHeight: 1.1 }}>{title}</b>
      <span style={{ fontSize: 15, lineHeight: 1.6, color: MUTED_2 }}>{body}</span>
    </div>
  )
}

function Step({ n, title, body, last }: { n: string; title: string; body: string; last?: boolean }) {
  return (
    <div style={{ display: 'flex', gap: 18, alignItems: 'baseline', padding: '22px 0', borderTop: `1px solid ${LINE}`, borderBottom: last ? `1px solid ${LINE}` : undefined }}>
      <span style={{ font: `11px ${MONO}`, color: ACCENT }}>{n}</span>
      <div>
        <div style={{ fontSize: 19, fontWeight: 700, letterSpacing: '-0.025em' }}>{title}</div>
        <div style={{ fontSize: 14, lineHeight: 1.6, color: MUTED, marginTop: 6 }}>{body}</div>
      </div>
    </div>
  )
}

/**
 * Where one review's money goes: 90 to the curator for any decision, 10 to the
 * platform. The example uses this playlist's live price when it is known.
 */
function SplitFigure({ price }: { price: string | null }) {
  const p = price === null ? null : Number(price)
  return (
    <div style={{ background: PANEL, border: `1px solid ${LINE}`, borderRadius: 3, padding: 'clamp(20px,2.4vw,28px)' }}>
      <div style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>
        One review{p !== null && Number.isFinite(p) ? ` · ${price} USDC on this playlist` : ''}
      </div>
      <div style={{ display: 'flex', height: 46, marginTop: 16, borderRadius: 2, overflow: 'hidden', gap: 2 }}>
        <div style={{ flex: 90, background: ACCENT, display: 'flex', alignItems: 'center', padding: '0 14px', font: `12px ${MONO}`, color: '#FFFFFF' }}>90%</div>
        <div style={{ flex: 10, background: PANEL_2, border: `1px solid ${LINE_2}`, display: 'flex', alignItems: 'center', justifyContent: 'center', font: `11px ${MONO}`, color: MUTED }}>10</div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginTop: 12, font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>
        <span>
          <span style={{ color: INK }}>Curator{p !== null && Number.isFinite(p) ? ` · ${usd(p * 0.9)}` : ''}</span> · accept or decline
        </span>
        <span>Fee{p !== null && Number.isFinite(p) ? ` · ${usd(p * 0.1)}` : ''} · fixed onchain</span>
      </div>
      <div style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${LINE}`, font: `11px ${MONO}`, lineHeight: 1.6, color: MUTED }}>
        No decision in 72 hours, or a pass: <span style={{ color: INK }}>100% back to the paying wallet</span>, no fee.
      </div>
    </div>
  )
}

/** Totals from the escrow's own record. Shown only when /api/v1/stats answers. */
function LiveCounters({ stats }: { stats: Stats }) {
  const tiles: { label: string; value: string; unit?: string }[] = [
    { label: 'Reviews decided', value: String(stats.reviews.decided) },
    { label: 'Paid to curators', value: usd(stats.usdc.paid_to_curators), unit: 'USDC' },
    { label: 'Refunded to artists', value: usd(stats.usdc.refunded_to_artists), unit: 'USDC' },
    medianTile(stats),
  ]
  return (
    <div style={{ marginTop: 28 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap', marginBottom: 12, font: `11px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span className="live-dot" />
          Live on Base Sepolia testnet
        </span>
        <span style={{ color: DIM }}>
          as of {new Date(stats.as_of).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
        </span>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(200px,1fr))', gap: 8 }}>
        {tiles.map((t) => (
          <div key={t.label} style={{ background: PANEL, border: `1px solid ${LINE}`, borderRadius: 3, padding: '16px 20px' }}>
            <div style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>{t.label}</div>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginTop: 10 }}>
              <span style={{ fontSize: 'clamp(30px,3vw,40px)', fontWeight: 800, letterSpacing: '-0.05em', lineHeight: 0.9 }}>{t.value}</span>
              {t.unit && <span style={{ font: `11px ${MONO}`, color: MUTED }}>{t.unit}</span>}
            </div>
            <a className="lnk" href={stats.contract_url} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-block', marginTop: 12, font: `10px ${MONO}`, letterSpacing: '0.1em', textTransform: 'uppercase', color: DIM }}>
              contract on Basescan ↗
            </a>
          </div>
        ))}
      </div>
    </div>
  )
}

/* ── comparison ───────────────────────────────────────────────────────── */

// Each figure below was checked against the page it links to on 2026-12-05.
const SRC = {
  shCredits: { href: 'https://www.submithub.com/help/QPHgFWDSCm82W7vLJ', title: 'SubmitHub · Standard vs premium credits' },
  shRefund: { href: 'https://www.submithub.com/help/exLp3hcQpJk5nrMLN', title: 'SubmitHub · Can I get a refund if I don’t like the response?' },
  grIntro: { href: 'https://help.groover.co/en/articles/2950583-groover-in-a-few-words', title: 'Groover · Groover in a few words' },
  grFeedback: { href: 'https://help.groover.co/en/articles/2975304-are-there-any-rules-for-giving-feedback', title: 'Groover · Rules for giving feedback' },
} as const

type Cell = { text: string; src?: keyof typeof SRC }

/*
  Do not claim Pitch402 takes a smaller cut than SubmitHub: SubmitHub does not
  publish its curators' share, so the row says exactly that.
*/
const ROWS: { label: string; submithub: Cell; groover: Cell; pitch402: string }[] = [
  // SubmitHub does not publish what a curator earns per credit, so no source link and no number.
  { label: 'Curator’s share', submithub: { text: 'not published' }, groover: { text: 'about 50% (€1 of a €2 pitch)', src: 'grIntro' }, pitch402: '90%, fixed onchain' },
  { label: 'If nobody answers', submithub: { text: 'credits back', src: 'shRefund' }, groover: { text: 'credits back', src: 'grIntro' }, pitch402: 'USDC back to your wallet; anyone can trigger it onchain' },
  { label: 'Minimum feedback on a no', submithub: { text: '20 words', src: 'shCredits' }, groover: { text: '15 words', src: 'grFeedback' }, pitch402: '20 words + a 1–5 fit rating' },
  { label: 'Reply window', submithub: { text: '72 hours', src: 'shCredits' }, groover: { text: '7 days', src: 'grIntro' }, pitch402: '72 hours, enforced by the contract' },
  { label: 'Proof the feedback wasn’t edited', submithub: { text: 'the platform’s word' }, groover: { text: 'the platform’s word' }, pitch402: 'hash in the payout transaction' },
]

function Comparison() {
  const th: React.CSSProperties = { textAlign: 'left', padding: '14px 16px', font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED, fontWeight: 400, borderBottom: `1px solid ${LINE_2}` }
  const td: React.CSSProperties = { padding: '14px 16px', borderBottom: `1px solid ${LINE}`, verticalAlign: 'top', fontSize: 14, lineHeight: 1.45 }
  return (
    <>
      <div style={{ overflowX: 'auto', border: `1px solid ${LINE}`, borderRadius: 3, background: PANEL }}>
        <table style={{ width: '100%', minWidth: 680, borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              <th style={{ ...th, width: '24%' }} scope="col">
                <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Question</span>
              </th>
              <th style={th} scope="col">SubmitHub</th>
              <th style={th} scope="col">Groover</th>
              <th style={{ ...th, color: INK, background: 'oklch(0.68 0.17 265 / 0.08)' }} scope="col">Pitch402</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((r) => (
              <tr key={r.label}>
                <th scope="row" style={{ ...td, textAlign: 'left', fontWeight: 700, letterSpacing: '-0.01em' }}>{r.label}</th>
                <CompetitorCell c={r.submithub} style={td} />
                <CompetitorCell c={r.groover} style={td} />
                <td style={{ ...td, color: INK, fontWeight: 600, background: 'oklch(0.68 0.17 265 / 0.08)' }}>{r.pitch402}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p style={{ margin: '14px 0 0', font: `11px ${MONO}`, lineHeight: 1.8, color: MUTED }}>
        Sources, as of Dec 2026:{' '}
        {Object.values(SRC).map((s, i) => (
          <span key={s.href}>
            {i > 0 && ' · '}
            <a className="lnk" href={s.href} target="_blank" rel="noopener noreferrer" style={{ color: MUTED_2, textDecoration: 'underline', textDecorationColor: LINE_2, textUnderlineOffset: 3 }}>
              {s.title}
            </a>
          </span>
        ))}
        . Pitch402 figures are what the PitchEscrow contract on Base Sepolia enforces.
      </p>
    </>
  )
}

function CompetitorCell({ c, style }: { c: Cell; style: React.CSSProperties }) {
  const s = c.src ? SRC[c.src] : null
  return (
    <td style={{ ...style, color: MUTED_2 }}>
      {c.text}
      {s && (
        <a
          className="lnk"
          href={s.href}
          target="_blank"
          rel="noopener noreferrer"
          title={s.title}
          style={{ display: 'block', marginTop: 4, font: `10px ${MONO}`, letterSpacing: '0.08em', textTransform: 'uppercase', color: DIM }}
        >
          source ↗ · Dec 2026
        </a>
      )}
    </td>
  )
}

/**
 * The design expressed hover with a `style-hover` attribute its own runtime
 * understood. React has no such thing, so those states live here.
 */
const CSS = `
a { color: ${INK}; text-decoration: none; }
::selection { background: ${INK}; color: ${BG}; }

.lnk:hover { color: ${ACCENT} !important; }

.btn-light, .btn-accent, .btn-ghost {
  display: inline-flex; align-items: center; gap: 10px;
  border-radius: 2px; letter-spacing: -0.015em; font-weight: 700;
  transition: background .15s ease, color .15s ease, border-color .15s ease;
}
.btn-light { background: ${INK}; color: ${BG}; padding: 10px 18px;
  font: 500 11px ${MONO}; letter-spacing: 0.1em; }
.btn-light:hover { background: ${ACCENT}; color: #FFFFFF; }
.btn-accent { background: ${ACCENT}; color: #FFFFFF; padding: 16px 26px; font-size: 15px; }
.btn-accent:hover { background: ${INK}; color: ${BG}; }
.btn-ghost { border: 1px solid ${LINE_2}; padding: 16px 26px; font-size: 15px; font-weight: 600; }
.btn-ghost:hover { border-color: ${INK}; }

.poster { transition: border-color .15s ease; }
.poster:hover { border-color: ${INK}; }

.band { display: flex; flex-direction: column; gap: 10px; padding: 20px;
  border: 1px solid ${LINE_2}; border-radius: 3px; background: ${PANEL};
  transition: border-color .15s ease, transform .12s ease; }

.live-dot { width: 7px; height: 7px; border-radius: 7px; background: oklch(0.75 0.16 145);
  box-shadow: 0 0 0 0 oklch(0.75 0.16 145 / 0.6); animation: live-pulse 2.4s ease-out infinite; }
@keyframes live-pulse { 0% { box-shadow: 0 0 0 0 oklch(0.75 0.16 145 / 0.55); } 70%, 100% { box-shadow: 0 0 0 7px oklch(0.75 0.16 145 / 0); } }
@media (prefers-reduced-motion: reduce) { .live-dot { animation: none; } }

html { scroll-behavior: smooth; }
`
