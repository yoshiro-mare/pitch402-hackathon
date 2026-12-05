'use client'

/**
 * The landing page, ported from the Claude Design bundle.
 *
 * Everything a visitor counts here comes from the same API an agent reads:
 * the review price, the review slots left this cycle, the playlist's genres,
 * AI policy and vetting, and the curator's public record. If that call fails
 * the numbers read "—" rather than inventing any.
 *
 * Since v3 the artist pays for a review, not a position: one flat price, and
 * the curator is paid for a decision, accept or decline. Nothing here implies
 * that a slot number is a place on the playlist.
 */

import { useEffect, useState } from 'react'
import Image from 'next/image'
import { FEEDBACK_RULES, KEPT_AFTER_DAYS, REVIEW_WINDOW_HOURS } from '@/config/pitch402.config'

import { ACCENT, BG, DIM, GUTTER, INK, LINE, LINE_2, MAX_W, MONO, MUTED, MUTED_2, PANEL } from './theme'
import { ListingFacts, TrustFacts, UIStyles, type CuratorTrust, type Listing } from './ui'

const API = '/api/v1/playlists/demo'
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

export default function Landing() {
  const [inv, setInv] = useState<Inventory>(UNKNOWN)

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
          <a className="lnk" href="#rails">The rail</a>
          <a className="lnk" href="#reviews">Reviews</a>
          <a className="lnk" href="#agents">Agents</a>
          <a className="lnk" href="/curator">Curator sign-in</a>
          <a className="btn-light" href="#portal">Open the Pitch portal</a>
        </nav>
      </header>

      {/* ── hero ───────────────────────────────────────────────────────── */}
      <section
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit,minmax(330px,1fr))',
          gap: 'clamp(28px,4vw,56px)',
          alignItems: 'end',
          padding: 'clamp(30px,5vw,70px) 0 clamp(40px,6vw,90px)',
        }}
      >
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, font: `11px ${MONO}`, letterSpacing: '0.16em', textTransform: 'uppercase', color: MUTED }}>
            <span style={{ width: 26, height: 1, background: ACCENT }} />
            <span>Pay for a review · x402 · Base Sepolia</span>
          </div>
          {/*
            Three words, set one per line. The type is smaller than the two-line
            headline it replaces because "PLAYLIST" and "PITCHING" are longer
            than "SHELF" — at the old size the longest line overflowed the
            column.
          */}
          <h1 style={{ margin: '26px 0 0', fontSize: 'clamp(40px,8.4vw,118px)', lineHeight: 0.84, letterSpacing: '-0.055em', fontWeight: 800, textTransform: 'uppercase' }}>
            Agentic
            <br />
            Playlist
            <br />
            Pitching
          </h1>
          <p style={{ margin: '30px 0 0', fontSize: 'clamp(16px,1.5vw,19px)', lineHeight: 1.5, color: MUTED_2, maxWidth: '30em' }}>
            The artist, or their agent, pays a curator for a review. The curator accepts and adds the track to their own Spotify
            playlist, or declines with real feedback. They are paid either way. Silence refunds the artist.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginTop: 36 }}>
            <a className="btn-accent" href="#portal">
              Pitch a track{inv.reviewPrice ? ` — ${inv.reviewPrice} USDC per review` : ''}
            </a>
            <a className="btn-ghost" href="#rails">
              How the rail works
            </a>
          </div>
        </div>

        <div>
          <div style={{ position: 'relative', aspectRatio: '4/3', borderRadius: 4, overflow: 'hidden', background: PANEL }}>
            <div style={{ position: 'absolute', inset: 0, background: 'repeating-linear-gradient(0deg,rgba(241,239,233,0.05) 0px,rgba(241,239,233,0.05) 1px,transparent 1px,transparent 22px)' }} />
            <div style={{ position: 'absolute', inset: 0, background: `radial-gradient(90% 70% at 50% 40%,oklch(0.68 0.17 265 / 0.28) 0%,rgba(11,11,10,0) 62%)` }} />
            <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '12% 18% 24%' }}>
              <Image src="/pitch402-mark.png" alt="" width={553} height={575} style={{ width: '100%', height: '100%', objectFit: 'contain', filter: 'invert(1)', opacity: 0.94 }} />
            </div>
          </div>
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
          <Image src="/pitch-thumbnail.jpg" alt="Pitch402 — the pitch" width={1280} height={720} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: 0.72 }} />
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

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'clamp(20px,4vw,56px)', padding: '26px 0', borderTop: `1px solid ${LINE}`, borderBottom: `1px solid ${LINE}`, font: `11px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>
        <span>One flat price</span>
        <span>Paid for a decision</span>
        <span>Silence refunds</span>
        <span style={{ color: INK }}>No inbox, no signup</span>
      </div>

      {/* ── the rail ───────────────────────────────────────────────────── */}
      <section id="rails" style={{ padding: 'clamp(56px,8vw,110px) 0' }}>
        <p style={{ margin: 0, fontSize: 'clamp(24px,3.4vw,46px)', lineHeight: 1.1, letterSpacing: '-0.04em', fontWeight: 700, maxWidth: '24em' }}>
          The new creator economy will not email thousands of pitches to A&amp;R. It will hit an endpoint
          autonomous agents can interact with.
        </p>
        <p style={{ margin: '22px 0 0', fontSize: 16, lineHeight: 1.6, color: MUTED, maxWidth: '38em' }}>
          Pitch402 is that endpoint for the one resource that still matters in music: being on the list.
        </p>

        <div style={{ marginTop: 'clamp(36px,5vw,64px)', borderTop: `1px solid ${LINE}` }}>
          <Rail
            n="01"
            title="One flat price"
            body={`The curator sets one price per review${inv.reviewPrice ? `, ${inv.reviewPrice} USDC on this playlist` : ''}. It does not depend on a slot number, a position on the playlist, or how long a track stays: paying for those would be paying for placement. The amount is fixed at payment and never repriced.`}
            figure={<PriceFigure />}
          />
          <Rail
            n="02"
            title="Paid for a decision"
            body={`The USDC waits in an onchain escrow. The curator accepts with a note, and the track is added to their own Spotify playlist, or declines with at least ${FEEDBACK_RULES.declineMinWords} words of feedback and a fit rating. Either way they are paid, so yes is never the only way to earn. No decision within ${REVIEW_WINDOW_HOURS} hours, or a pass, refunds the artist in full.`}
            figure={<SlotFigure />}
          />
          <Rail
            n="03"
            title="Machine-readable discovery"
            body="Every response carries the exact URL to call next, and the service describes itself to any crawling agent. No scraping, no login, no human approval."
            figure={<DiscoveryFigure />}
          />
        </div>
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

      {/* ── reviews ────────────────────────────────────────────────────── */}
      <section id="reviews" style={{ paddingBottom: 'clamp(56px,8vw,110px)' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap', marginBottom: 30 }}>
          <h2 style={{ margin: 0, fontSize: 'clamp(28px,4vw,54px)', lineHeight: 1, letterSpacing: '-0.045em', fontWeight: 800, textTransform: 'uppercase' }}>What a review buys</h2>
          <span style={{ font: `11px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>
            {inv.known && inv.slotsRemaining !== null ? `${inv.slotsRemaining} of ${inv.slotsPerCycle} review slots left` : 'loading'}
          </span>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(220px,1fr))', gap: 12 }}>
          <Outcome
            label="Accept"
            title="Added to the playlist"
            body={`A note of at least ${FEEDBACK_RULES.acceptMinWords} words, and the track goes on the curator’s own Spotify playlist. The curator is paid.`}
            color={ACCENT}
          />
          <Outcome
            label="Decline"
            title="Feedback you can use"
            body={`At least ${FEEDBACK_RULES.declineMinWords} words and a fit rating from ${FEEDBACK_RULES.fitMin} to ${FEEDBACK_RULES.fitMax}. The curator is paid the same as for a yes.`}
            color={INK}
          />
          <Outcome
            label="Silence or pass"
            title="Refunded in full"
            body={`No decision within ${REVIEW_WINDOW_HOURS} hours, or the curator passes without reviewing: every cent goes back to the wallet that paid.`}
            color={DIM}
          />
        </div>
        <p style={{ margin: '24px 0 0', fontSize: 15, lineHeight: 1.6, color: MUTED, maxWidth: '40em' }}>
          The feedback is hashed into the payout transaction, so nobody can edit it after the curator is paid. Artists rate how
          useful it was, and the curator&rsquo;s record shows it next to how many accepted tracks were still on the playlist{' '}
          {KEPT_AFTER_DAYS} days later.
        </p>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', gap: 12, marginTop: 30 }}>
          <div className="band">
            <span style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>This playlist</span>
            {inv.known ? <ListingFacts listing={inv.listing} /> : <span style={{ color: MUTED }}>—</span>}
          </div>
          <div className="band">
            <span style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>Its curator&rsquo;s record</span>
            {inv.trust ? <TrustFacts trust={inv.trust} /> : <span style={{ color: MUTED }}>—</span>}
          </div>
        </div>
      </section>

      {/* ── agents ─────────────────────────────────────────────────────── */}
      <section id="agents" style={{ paddingBottom: 'clamp(56px,8vw,110px)' }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(300px,1fr))', gap: 'clamp(24px,4vw,48px)', alignItems: 'start' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 'clamp(28px,4vw,54px)', lineHeight: 1, letterSpacing: '-0.045em', fontWeight: 800, textTransform: 'uppercase' }}>
              What an agent
              <br />
              does, unaided
            </h2>
            <p style={{ margin: '24px 0 0', fontSize: 15, lineHeight: 1.6, color: MUTED, maxWidth: '32em' }}>
              Three calls, no inbox. The price is agreed before payment, and the receipt proves what the curator decided.
            </p>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <Step n="01" title="Ask the price" body="One call returns the review price, the curator’s record, the playlist’s AI policy, and the exact URL to call next." />
            <Step n="02" title="Answer the 402" body="The server demands payment in USDC with signed requirements. The wallet signs the amount it was quoted, and the money waits in escrow." />
            <Step n="03" title="Read the decision" body="Poll the submission: accepted or declined, with feedback whose hash is in the payout transaction. Rate it with one signature. Silence refunds." last />
          </div>
        </div>
      </section>

      {/* ── cta ────────────────────────────────────────────────────────── */}
      <section style={{ position: 'relative', borderRadius: 4, overflow: 'hidden', marginBottom: 'clamp(40px,6vw,80px)', background: PANEL }}>
        <div style={{ position: 'relative', padding: 'clamp(40px,7vw,110px) clamp(24px,4vw,60px)' }}>
          <p style={{ margin: 0, fontSize: 'clamp(26px,3.8vw,52px)', lineHeight: 1.05, letterSpacing: '-0.045em', fontWeight: 700, maxWidth: '24em' }}>
            Once that rail exists, labels, managers, and scouts can run the same motion while they sleep and anyone can build the next layer on top of it.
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

function Rail({ n, title, body, figure }: { n: string; title: string; body: string; figure: React.ReactNode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(260px,1fr))', gap: 'clamp(18px,3vw,40px)', padding: 'clamp(26px,3vw,38px) 0', borderBottom: `1px solid ${LINE}`, alignItems: 'start' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 16 }}>
        <span style={{ font: `11px ${MONO}`, color: ACCENT }}>{n}</span>
        <h3 style={{ margin: 0, fontSize: 'clamp(22px,2.4vw,32px)', letterSpacing: '-0.035em', fontWeight: 700 }}>{title}</h3>
      </div>
      <p style={{ margin: 0, fontSize: 15, lineHeight: 1.6, color: MUTED_2 }}>{body}</p>
      {figure}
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

function Outcome({ label, title, body, color }: { label: string; title: string; body: string; color: string }) {
  return (
    <div className="band">
      <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ width: 14, height: 14, borderRadius: 2, background: color, border: `1px solid ${LINE_2}` }} />
        <span style={{ font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>{label}</span>
      </span>
      <b style={{ fontSize: 20, fontWeight: 800, letterSpacing: '-0.03em' }}>{title}</b>
      <span style={{ fontSize: 14, lineHeight: 1.6, color: MUTED_2 }}>{body}</span>
    </div>
  )
}

/** Equal bars: every review on a playlist costs the same, whatever its slot. */
function PriceFigure() {
  return (
    <div style={{ position: 'relative', aspectRatio: '16/10', borderRadius: 3, overflow: 'hidden', background: PANEL }}>
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'flex-end', gap: '3%', padding: '16% 9%' }}>
        {Array.from({ length: 10 }, (_, i) => (
          <div key={i} style={{ flex: 1, height: '52%', background: i === 0 ? ACCENT : '#2E2C28', borderRadius: 1 }} />
        ))}
      </div>
      <div style={{ position: 'absolute', left: '9%', right: '9%', bottom: '16%', height: 1, background: '#3A3833' }} />
    </div>
  )
}

/** One review lighting up in a row of empties: a decision made. */
function SlotFigure() {
  return (
    <div style={{ position: 'relative', aspectRatio: '16/10', borderRadius: 3, overflow: 'hidden', background: PANEL }}>
      <div style={{ position: 'absolute', left: '8%', right: '8%', bottom: '26%', height: 2, background: LINE_2 }} />
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'flex-end', gap: '2.4%', padding: '0 8% 26%' }}>
        {Array.from({ length: 8 }, (_, i) =>
          i === 3 ? (
            <div key={i} style={{ flex: 1, height: '78%', background: ACCENT, borderRadius: 2, boxShadow: `0 0 26px 2px oklch(0.68 0.17 265 / 0.4)` }} />
          ) : (
            <div key={i} style={{ flex: 1, height: '58%', background: '#1C1A18', border: '1px solid #2E2C28', borderRadius: 2 }} />
          ),
        )}
      </div>
    </div>
  )
}

/** A scan line sweeping a ruled field: agent.json and llms.txt being read. */
function DiscoveryFigure() {
  return (
    <div style={{ position: 'relative', aspectRatio: '16/10', borderRadius: 3, overflow: 'hidden', background: PANEL }}>
      <div style={{ position: 'absolute', inset: 0, background: 'repeating-linear-gradient(101deg,rgba(241,239,233,0.42) 0px,rgba(241,239,233,0.42) 1px,transparent 1px,transparent 13px)' }} />
      <div style={{ position: 'absolute', inset: 0, background: 'repeating-linear-gradient(101deg,rgba(241,239,233,0.14) 0px,rgba(241,239,233,0.14) 1px,transparent 1px,transparent 5px)' }} />
      <div style={{ position: 'absolute', inset: 0, background: 'radial-gradient(120% 90% at 100% 50%,rgba(11,11,10,0) 0%,rgba(11,11,10,0.55) 42%,rgba(11,11,10,0.97) 78%)' }} />
      <div style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: 2, background: ACCENT, boxShadow: `0 0 22px 3px oklch(0.68 0.17 265 / 0.45)` }} />
      <div style={{ position: 'absolute', right: 18, bottom: 14, font: `10px ${MONO}`, letterSpacing: '0.14em', textTransform: 'uppercase', color: MUTED }}>agent.json · llms.txt</div>
    </div>
  )
}

/**
 * The design expressed hover with a `style-hover` attribute its own runtime
 * understood. React has no such thing, so those states live here.
 */
const CSS = `
a { color: ${INK}; text-decoration: none; }
::selection { background: ${INK}; color: ${BG}; }

.lnk:hover { color: ${ACCENT}; }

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

html { scroll-behavior: smooth; }
`
