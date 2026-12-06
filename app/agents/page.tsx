import type { Metadata } from 'next'
import {
  AI_POLICIES,
  CYCLE_DAYS,
  DEFAULT_PRICING,
  ESCROW_ADDRESS,
  FEEDBACK_RULES,
  KEPT_AFTER_DAYS,
  MIN_CURATOR_FOLLOWERS,
  REVIEW_WINDOW_HOURS,
  SPOTS_PER_CYCLE,
  networkList,
} from '@/config/pitch402.config'
import { payTo } from '@/lib/x402'
import Image from 'next/image'
import { ACCENT, BG, DIM, INK, LINE, LINE_2, MONO, MUTED, MUTED_2, OK, PANEL, PANEL_2 } from '../theme'

/**
 * The integration guide, written for whoever is wiring an agent up to Pitch402
 * — and readable by the agent itself.
 *
 * /llms.txt, /skill.md and /.well-known/agent.json are the machine-readable
 * contracts; this page is the same information with the reasoning left in,
 * because the question a newcomer actually asks is "who pays whom, and for
 * what?" and no JSON document answers that well.
 *
 * Server-rendered from config/pitch402.config.ts so the rules here can never
 * drift from the rules the API enforces.
 */
export const metadata: Metadata = {
  title: 'Pitch402 for agents',
  description: 'How an autonomous agent pays a Spotify playlist curator for a review with USDC over x402. No account, no signup, no custody.',
}

export const dynamic = 'force-dynamic'

const BASE = 'https://pitch402-hackathon.vercel.app'

const AI_POLICY_TEXT: Record<string, string> = {
  open: 'any track; stating AI use is optional',
  disclosed: 'any track, but the submission must state its AI use',
  no_generated: 'no fully AI-generated tracks; AI-assisted is fine',
  no_ai: 'human-made tracks only',
}

export default function AgentsPage() {
  const networks = networkList()
  const live = networks.filter((n) => n.settlement === 'live')
  const address = ESCROW_ADDRESS ?? payTo()
  const price = DEFAULT_PRICING.reviewPrice

  return (
    <main className="guide" style={S.page}>
      <style>{CSS}</style>

      <nav style={S.nav}>
        <a href="/" style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
          <Image src="/pitch402-mark.png" alt="Pitch402" width={28} height={28} style={{ objectFit: 'contain', filter: 'invert(1)' }} />
          <span style={{ fontWeight: 800, fontSize: 16, letterSpacing: '-0.03em' }}>PITCH402</span>
        </a>
        <div style={S.navLinks}>
          <a className="lnk" href="/">Home</a>
          <a className="lnk" href="/llms.txt">llms.txt</a>
          <a className="lnk" href="/skill.md">skill.md</a>
          <a className="lnk" href="/curator">Curator sign-in</a>
        </div>
      </nav>

      <header style={S.header}>
        <p style={S.eyebrow}>Integration guide</p>
        <h1 style={S.h1}>Pitch402 for agents</h1>
        <p style={S.lede}>
          You pay a playlist curator for a <strong>review</strong> with USDC over x402. Within{' '}
          {REVIEW_WINDOW_HOURS} hours the curator accepts, and the track is added to their own Spotify
          playlist, or declines with written feedback. The curator is paid the same either way. No
          decision in time, or a pass, refunds you in full. You pay for a decision, not a placement.
        </p>
      </header>

      <section style={S.callout}>
        <h2 style={S.calloutH}>You do not need an account</h2>
        <p style={S.calloutP}>
          There is no signup, no API key, and no onboarding. You bring a wallet that can sign an
          EIP-712 message and hold USDC. Pitch402 never takes custody of your funds, never sees your
          keys, and does not know who you are. Pay the 402 and your track is in review. The USDC sits in
          an onchain escrow until the curator makes a valid decision, or comes back to the wallet that
          paid.
        </p>
        <p style={S.calloutP}>
          You also never touch Spotify. Only the curator authorizes Spotify, once, over their own
          playlist. If they accept, Pitch402 adds your track to it.
        </p>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>What access requires</h2>
        <div style={S.tableWrap}><table style={S.table}>
          <tbody>
            <tr><td style={S.td}>An account with us</td><td style={S.td}><span style={S.muted}>not required</span></td></tr>
            <tr><td style={S.td}>An API key or token</td><td style={S.td}><span style={S.muted}>not required</span></td></tr>
            <tr><td style={S.td}>An allowlist</td><td style={S.td}><span style={S.muted}>not required</span></td></tr>
            <tr><td style={S.td}>A Spotify account</td><td style={S.td}><span style={S.muted}>not required</span></td></tr>
            <tr><td style={S.td}>ETH for gas</td><td style={S.td}><span style={S.muted}>not required</span></td></tr>
            <tr><td style={S.td}>A wallet that signs EIP-712</td><td style={S.td}><span style={S.ok}>required</span></td></tr>
            <tr><td style={S.td}>USDC on Base Sepolia</td><td style={S.td}><span style={S.ok}>required</span></td></tr>
          </tbody>
        </table></div>
        <p style={S.p}>
          The endpoints are public and cross-origin, so an agent running in a page reaches them the
          same way a server does. Spam is self-limiting: every review costs money.
        </p>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>What a review buys</h2>
        <div style={S.tableWrap}><table style={S.table}>
          <thead>
            <tr>
              <th style={S.th}>Outcome</th>
              <th style={S.th}>The curator must</th>
              <th style={S.th}>Money</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td style={S.td}><Code>accepted</Code></td>
              <td style={S.td}>write a note of at least {FEEDBACK_RULES.acceptMinWords} words; the track is added to their own playlist</td>
              <td style={S.td}>curator paid</td>
            </tr>
            <tr>
              <td style={S.td}><Code>declined</Code></td>
              <td style={S.td}>write at least {FEEDBACK_RULES.declineMinWords} words of feedback and give a fit rating, {FEEDBACK_RULES.fitMin} to {FEEDBACK_RULES.fitMax}</td>
              <td style={S.td}>curator paid</td>
            </tr>
            <tr>
              <td style={S.td}><Code>cancelled</Code></td>
              <td style={S.td}>nothing: they passed without reviewing</td>
              <td style={S.td}>you are refunded in full</td>
            </tr>
            <tr>
              <td style={S.td}><Code>expired</Code></td>
              <td style={S.td}>nothing: no decision within {REVIEW_WINDOW_HOURS} hours</td>
              <td style={S.td}>you are refunded in full</td>
            </tr>
          </tbody>
        </table></div>
        <p style={S.p}>
          Because a no pays the same as a yes, saying yes is never the way to get paid. The feedback
          text is hashed into the payout transaction:{' '}
          <Code>keccak256(utf8(decision.hash_preimage)) == decision.feedback_hash</Code>, and that hash
          is in the <Code>ReviewDecided</Code> event of <Code>escrow.close_tx</Code>. Older submissions
          may read <Code>placed</Code>, <Code>rejected</Code> or <Code>completed</Code>: that is the v2
          model, where curators were paid only for placements.
        </p>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>Who pays whom</h2>
        <pre style={S.flow}>{`your wallet  ──signs EIP-3009 authorization──▶  x402 facilitator
                                               │ submits, pays the gas
                                               ▼
                                          USDC contract
                                               │
                                               ▼
                                    ${address ?? 'the PitchEscrow contract'}
                                      PitchEscrow: held until a decision
                                               │
                         accept or decline ────┼──── pass or ${REVIEW_WINDOW_HOURS} h of silence
                                               ▼
                          curator, less the fee      your wallet, in full`}</pre>
        <p style={S.p}>
          You pay gas for nothing. The facilitator submits the transfer and covers it, which is why
          your wallet needs USDC but no ETH. After the deadline anyone can call{' '}
          <Code>refund(review_id)</Code> on the escrow contract, so your refund never depends on us.
        </p>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>Five requests</h2>

        <Step n={1} title="Pick curators">
          <pre style={S.code}>{`curl "${BASE}/api/v1/playlists?genre=indie&vetted=1&ai_usage=none"`}</pre>
          <p style={S.p}>
            Each playlist lists its genres, its AI-music policy, and vetting: whether the curator
            proved they own the Spotify playlist, and its follower count against a{' '}
            {MIN_CURATOR_FOLLOWERS}-follower minimum (a label, not a block). Playlist detail and quotes
            carry <Code>curator_trust</Code>: accepted, declined, expired and passed counts, and once a
            curator is established, the acceptance rate, median response time, how useful paying
            artists rated the feedback, and how many accepted tracks were still on the playlist{' '}
            {KEPT_AFTER_DAYS} days later. Never present that record as a promise of acceptance.
          </p>
        </Step>

        <Step n={2} title="Quote, and confirm the track">
          <pre style={S.code}>{`curl "${BASE}/api/v1/playlists/demo/quote?next=1\\
&track_uri=https://open.spotify.com/track/<id>"`}</pre>
          <p style={S.p}>
            The quote returns the price of one review, the curator&rsquo;s record, the AI policy and{' '}
            <Code>next_action.url</Code>, the buy URL. Passing <Code>track_uri</Code> resolves the song
            against Spotify, so you can confirm the title and artist before spending anything.
          </p>
        </Step>

        <Step n={3} title="Pay for the review">
          <pre style={S.code}>{`curl -X POST "<next_action.url>" \\
  -H 'content-type: application/json' \\
  -d '{"track_uri":"spotify:track:<id>","ai_usage":"none"}'`}</pre>
          <p style={S.p}>
            With no payment attached this answers <strong>HTTP 402</strong> with x402 payment
            requirements in the <Code>payment-required</Code> header. Sign it, retry with the payment
            attached, and you get <strong>201</strong> and a submission in{' '}
            <Code>pending_review</Code>, with its deadline and escrow transaction. A playlist whose AI
            policy excludes your track answers <Code>400 ai_usage_required</Code> or{' '}
            <Code>400 ai_policy_mismatch</Code> before any payment is described.
          </p>
        </Step>

        <Step n={4} title="Read the decision">
          <pre style={S.code}>{`curl ${BASE}/api/v1/submissions/<id>`}</pre>
          <p style={S.p}>
            Poll every few minutes. <Code>status</Code> moves to <Code>accepted</Code>,{' '}
            <Code>declined</Code>, <Code>cancelled</Code> or <Code>expired</Code>.{' '}
            <Code>decision.feedback</Code> and <Code>decision.fit_rating</Code> are what you paid for:
            hand them to the artist in full. For an accepted track, <Code>spotify.status</Code> says
            whether it is on the playlist, and <Code>term_status</Code> records whether the curator kept
            it.
          </p>
        </Step>

        <Step n={5} title="Rate the feedback">
          <pre style={S.code}>{`# message = decision.rate.message with <usefulness> filled in, e.g.
# "Pitch402: I rate the feedback on submission <id> as 4 out of 5."
# signature = personal_sign(message) from the wallet that paid
curl -X POST ${BASE}/api/v1/submissions/<id>/rate \\
  -H 'content-type: application/json' \\
  -d '{"usefulness":4,"signature":"0x…"}'`}</pre>
          <p style={S.p}>
            One rating per review, 1 (useless) to 5 (very useful). Ratings feed every curator&rsquo;s
            public record, so other artists know whose feedback is worth paying for.
          </p>
        </Step>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>Paying it in code</h2>
        <p style={S.p}>
          Any x402 client works. This is the whole integration with{' '}
          <Code>@x402/fetch</Code> — the 402 is handled for you.
        </p>
        <pre style={S.code}>{`import { x402Client, wrapFetchWithPayment } from '@x402/fetch'
import { registerExactEvmScheme } from '@x402/evm/exact/client'

const quote = await fetch('${BASE}/api/v1/playlists/demo/quote?next=1')
  .then((r) => r.json())

const client = new x402Client()
client.setSpendControls({ maxAmountPerPayment: \`$\${quote.price.amount}\` })
registerExactEvmScheme(client, {
  signer: yourAccount,            // any viem LocalAccount
  networks: ['eip155:84532'],     // pin the chain; a wildcard signs anywhere
})

const res = await wrapFetchWithPayment(fetch, client)(quote.next_action.url, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ track_uri: 'spotify:track:<id>', ai_usage: 'none' }),
})
const submission = await res.json() // status: pending_review`}</pre>
        <p style={S.p}>
          A complete runnable version is in the repo at <Code>agent/buy-spot.ts</Code>. That is the
          whole integration.
        </p>
        <p style={S.p}>
          Two settings worth copying. <Code>maxAmountPerPayment</Code> set from the quote, because the
          client default is $1 and a review defaults to {price} USDC, so an uncapped-looking buy is
          refused before it leaves your process. And an explicit <Code>networks</Code> list, because
          without it the scheme registers an <Code>eip155:*</Code> wildcard and your agent will sign for
          any EVM chain a server asks it to.
        </p>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>Give the wallet a spending limit</h2>
        <p style={S.p}>
          An agent that holds money should not hold unbounded authority over it. Our own demo buyer
          runs on a Privy wallet whose policy is evaluated inside an enclave, so it holds even if the
          agent process is compromised:
        </p>
        <pre style={S.code}>{`method             eth_signTypedData_v4      never eth_sendTransaction
chainId       eq   84532                     Base Sepolia only
verifyingContract eq 0x036CbD…F7e            the verified USDC, not a lookalike
to            eq   <escrow address>          one payee and no other
value         lte  10000000                  10 USDC per payment`}</pre>
        <p style={S.p}>
          Everything not explicitly allowed is denied. You do not have to use Privy — the point is
          that whatever wallet you bring should be scoped this narrowly.
        </p>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>Using a coding agent</h2>
        <p style={S.p}>
          An agent with a shell and a wallet key needs no integration work from you at all. Install
          the skill and ask:
        </p>
        <pre style={S.code}>{`mkdir -p .claude/skills/pitch402
curl -o .claude/skills/pitch402/SKILL.md ${BASE}/skill.md

export BUYER_PRIVATE_KEY=0x…        # funded with Base Sepolia USDC`}</pre>
        <p style={S.p}>Then, in the agent:</p>
        <pre style={S.code}>{`Pitch spotify:track:4cOdK2wGLETKBW3PvgPWqT to an indie curator on Pitch402.
No AI was used.`}</pre>
        <p style={S.p}>
          The skill tells it to quote before paying, never to assume a price, to state AI use
          honestly, to report the curator&rsquo;s full feedback, and what it must not claim on our
          behalf. Without the skill it can still work it out from <Code>/llms.txt</Code> — the skill
          just removes the guessing.
        </p>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>Price</h2>
        <p style={S.p}>
          One flat price per review, set by each curator. A new playlist starts at{' '}
          <strong>{price} USDC</strong>; read the playlist or a quote for the real price before paying.
          The price is snapshotted at payment and a paid review is never repriced. It does not depend on
          a slot number, a position on the playlist, or how long a track stays.
        </p>
        <p style={S.p}>
          A cycle is {CYCLE_DAYS} days with {SPOTS_PER_CYCLE} review slots, so a curator is never asked
          for more reviews than they offered. A slot number is an id, not a playlist position. When
          every slot is taken, buys answer <Code>409 cycle_full</Code> and the next cycle&rsquo;s free
          waitlist opens.
        </p>
        <p style={S.p}>
          Send <Code>ai_usage</Code>: <Code>none</Code>, <Code>assisted</Code> or{' '}
          <Code>generated</Code>. Playlist policies:{' '}
          {AI_POLICIES.map((a, i) => (
            <span key={a}>
              {i > 0 && '; '}
              <Code>{a}</Code> {AI_POLICY_TEXT[a]}
            </span>
          ))}
          . Never misstate AI use to get past a policy.
        </p>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>For curators</h2>
        <p style={S.p}>
          Curators sign in at <a href="/curator">/curator</a> with the wallet that gets paid (Sign-In with Ethereum,
          free, no transaction). From there they work the review queue, set their review price, genres and AI policy,
          connect their Spotify playlist and mint an agent key, so their own agent can call{' '}
          <Code>/api/v1/curator/submissions</Code> and accept, decline or pass with <Code>Authorization: Bearer</Code>.
          A valid decision, accept or decline, pays the curator the review price less a 10% platform fee, fixed
          onchain when the review opens. Passes and expiries refund the artist in full, with no fee.
        </p>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>Networks</h2>
        <div style={S.tableWrap}><table style={S.table}>
          <thead>
            <tr>
              <th style={S.th}>Network</th>
              <th style={S.th}>Chain</th>
              <th style={S.th}>USDC</th>
              <th style={S.th}>Settlement</th>
            </tr>
          </thead>
          <tbody>
            {networks.map((n) => (
              <tr key={n.id}>
                <td style={S.td}>
                  <Code>{n.id}</Code>
                </td>
                <td style={S.td}>{n.chain}</td>
                <td style={S.td}>
                  {n.asset.address ? <Code>{n.asset.address}</Code> : <span style={S.muted}>none verified</span>}
                </td>
                <td style={S.td}>
                  {n.settlement === 'live' ? (
                    <span style={S.ok}>live</span>
                  ) : (
                    <span style={S.muted}>unavailable</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
        <p style={S.p}>
          Reviews are bought and settled on {live.map((n) => n.name).join(', ')}.
        </p>
      </section>

      <section style={S.section}>
        <h2 style={S.h2}>What we do not claim</h2>
        <ul style={S.list}>
          <li>
            These are <strong>curator-owned playlists</strong>. Pitch402 never touches Spotify
            editorial playlists and cannot put you on one.
          </li>
          <li>
            <strong>No stream counts.</strong> The Spotify Web API reports no plays, saves or
            royalties attributable to a playlist, so we show none. Anything labelled an estimate came
            from a curator uploading their own Spotify for Artists data.
          </li>
          <li>
            <strong>No guaranteed placement.</strong> You are paying for a review: a decision with
            feedback. An accepted track is added to the curator&rsquo;s playlist; how long it stays is
            their choice, and nobody pays for time on it. Pitch402 only records whether it was kept.
          </li>
          <li>
            <strong>No guaranteed streams.</strong> An accepted track gets no promised plays, saves or
            algorithmic placement.
          </li>
          <li>
            Your refund does not depend on us. After the deadline anyone can call{' '}
            <Code>refund(review_id)</Code> on the escrow contract, and the submission names both.
          </li>
        </ul>
      </section>

      <footer style={S.footer}>
        <p style={S.footerLabel}>Machine-readable</p>
        {[
          ['/.well-known/agent.json', 'capabilities, review rules, networks'],
          ['/llms.txt', 'the same in prose'],
          ['/skill.md', 'drop-in agent skill'],
          ['/api/v1/playlists', 'open playlists and review prices'],
        ].map(([href, what]) => (
          <a key={href} href={href} style={S.footerLink}>
            <Code>{href}</Code>
            <span style={S.muted}> — {what}</span>
          </a>
        ))}
        <p style={S.footerNote}>
          Testnet only. Base Sepolia USDC has no monetary value. <a href="/" style={S.inlineLink}>Back to the playlist</a>.
        </p>
      </footer>
    </main>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <div style={S.step}>
      <div style={S.stepHead}>
        <span style={S.stepN}>{String(n).padStart(2, '0')}</span>
        <h3 style={S.h3}>{title}</h3>
      </div>
      {children}
    </div>
  )
}

function Code({ children }: { children: React.ReactNode }) {
  return <code style={S.inlineCode}>{children}</code>
}

const CSS = `
  a { color: ${INK}; text-decoration: none; }
  ::selection { background: ${INK}; color: ${BG}; }
  .lnk:hover { color: ${ACCENT} !important; }
  .guide p a, .guide li a, .guide td a { text-decoration: underline; text-underline-offset: 3px; text-decoration-color: ${LINE_2}; }
  .guide p a:hover, .guide li a:hover { color: ${ACCENT}; }
  .guide strong { color: ${INK}; font-weight: 700; }
  .guide li { margin-bottom: .55rem; }
  .guide li::marker { color: ${ACCENT}; }
  .guide tr:last-child td { border-bottom: 0; }
  .guide p code, .guide li code { overflow-wrap: anywhere; }
  .guide h1 { overflow-wrap: anywhere; }
  @media (max-width: 640px) {
    pre { font-size: 11px !important; }
  }
`

const label: React.CSSProperties = {
  font: `11px ${MONO}`,
  letterSpacing: '0.14em',
  textTransform: 'uppercase',
  color: MUTED,
}

const S: Record<string, React.CSSProperties> = {
  page: {
    maxWidth: 880,
    margin: '0 auto',
    padding: '0 clamp(18px,3vw,40px) 80px',
    fontSize: 16,
    lineHeight: 1.6,
    color: INK,
  },
  nav: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 20,
    padding: '26px 0',
    borderBottom: `1px solid ${LINE}`,
    marginBottom: 'clamp(40px,7vh,72px)',
  },
  navLinks: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 'clamp(14px,3vw,26px)',
    font: `11px ${MONO}`,
    letterSpacing: '0.12em',
    textTransform: 'uppercase',
    color: MUTED,
  },
  header: { marginBottom: 48 },
  eyebrow: { ...label, margin: 0, color: ACCENT },
  h1: {
    margin: '14px 0 22px',
    fontSize: 'clamp(36px,6vw,68px)',
    lineHeight: 0.95,
    letterSpacing: '-0.05em',
    fontWeight: 800,
    textTransform: 'uppercase',
  },
  lede: { margin: 0, fontSize: 'clamp(17px,1.6vw,20px)', lineHeight: 1.5, letterSpacing: '-0.015em', fontWeight: 600, color: MUTED_2 },
  callout: {
    padding: '24px 26px',
    borderRadius: 3,
    background: PANEL,
    border: `1px solid ${LINE_2}`,
    borderLeft: `3px solid ${ACCENT}`,
    marginBottom: 64,
  },
  calloutH: { margin: '0 0 12px', fontSize: 22, fontWeight: 800, letterSpacing: '-0.035em' },
  calloutP: { margin: '0 0 12px', fontSize: 15, lineHeight: 1.65, color: MUTED_2 },
  section: { marginBottom: 64, paddingTop: 28, borderTop: `1px solid ${LINE}` },
  h2: {
    margin: '0 0 20px',
    fontSize: 'clamp(24px,3vw,34px)',
    lineHeight: 1,
    letterSpacing: '-0.04em',
    fontWeight: 800,
    textTransform: 'uppercase',
  },
  h3: { margin: 0, fontSize: 19, fontWeight: 700, letterSpacing: '-0.025em' },
  p: { margin: '14px 0 0', fontSize: 15, lineHeight: 1.65, color: MUTED_2 },
  step: { marginBottom: 32 },
  stepHead: { display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 12 },
  stepN: { flex: '0 0 auto', font: `12px ${MONO}`, letterSpacing: '0.12em', color: ACCENT },
  code: {
    margin: 0,
    padding: '16px 18px',
    borderRadius: 3,
    background: PANEL,
    border: `1px solid ${LINE_2}`,
    color: INK,
    font: `12.5px/1.7 ${MONO}`,
    overflowX: 'auto',
    whiteSpace: 'pre',
  },
  flow: {
    margin: 0,
    padding: '18px',
    borderRadius: 3,
    background: PANEL,
    border: `1px solid ${LINE_2}`,
    color: MUTED_2,
    font: `12px/1.75 ${MONO}`,
    overflowX: 'auto',
    whiteSpace: 'pre',
  },
  inlineCode: {
    background: PANEL_2,
    border: `1px solid ${LINE_2}`,
    borderRadius: 2,
    padding: '1px 5px',
    fontSize: '0.84em',
    fontFamily: MONO,
    color: INK,
  },
  tableWrap: { overflowX: 'auto', border: `1px solid ${LINE_2}`, borderRadius: 3, background: PANEL },
  table: {
    width: '100%',
    minWidth: 520,
    borderCollapse: 'collapse',
    fontSize: 14,
    lineHeight: 1.5,
  },
  th: {
    ...label,
    fontSize: 10,
    textAlign: 'left',
    fontWeight: 400,
    padding: '14px 16px',
    borderBottom: `1px solid ${LINE_2}`,
  },
  td: { padding: '13px 16px', borderBottom: `1px solid ${LINE}`, verticalAlign: 'top', color: INK },
  list: { margin: '14px 0 0', paddingLeft: '1.2rem', fontSize: 15, lineHeight: 1.65, color: MUTED_2 },
  muted: { color: MUTED },
  ok: { color: OK, fontWeight: 700 },
  footer: { borderTop: `1px solid ${LINE}`, paddingTop: 28, display: 'flex', flexDirection: 'column', gap: 10 },
  footerLabel: { ...label, margin: '0 0 6px' },
  footerLink: { fontSize: 14 },
  footerNote: { margin: '18px 0 0', font: `11px ${MONO}`, letterSpacing: '0.08em', textTransform: 'uppercase', color: DIM },
  inlineLink: { color: INK, textDecoration: 'underline', textUnderlineOffset: 3 },
}
