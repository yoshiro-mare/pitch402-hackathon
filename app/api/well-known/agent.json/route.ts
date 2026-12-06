import { type NextRequest } from 'next/server'
import {
  DEFAULT_NETWORK,
  SPOTS_PER_CYCLE,
  USDC_DECIMALS,
  ESCROW_ADDRESS,
  REVIEW_WINDOW_HOURS,
  CYCLE_DAYS,
  DEFAULT_PRICING,
  FEEDBACK_RULES,
  KEPT_AFTER_DAYS,
  MIN_CURATOR_FOLLOWERS,
  WAITLIST_PRIORITY_HOURS,
} from '@/config/pitch402.config'
import { baseUrl, json } from '@/lib/http'
import { storageBackend } from '@/lib/store'
import { serializePricing } from '@/lib/pricing'
import { networkSummaries } from '@/lib/networks'
import { currentFee } from '@/lib/fees'

export const dynamic = 'force-dynamic'

// Served at /.well-known/agent.json via a rewrite in next.config.mjs.
export async function GET(req: NextRequest) {
  const base = baseUrl(req)
  // Read from the escrow contract (feeBps), not configuration.
  const fee = await currentFee()

  return json({
    name: 'Pitch402',
    description:
      'Agent-native paid feedback from Spotify curators. The payment buys the review, never the playlist spot. An artist or their agent pays a curator for a review with USDC over x402. The curator accepts (the track is added to their own Spotify playlist) or declines with written feedback, and is paid either way. No decision in time refunds the artist in full.',
    version: '3.0.0',
    url: base,
    documentation: `${base}/llms.txt`,
    integration_guide: `${base}/agents`,
    skill: `${base}/skill.md`,
    payment: {
      protocol: 'x402',
      default_network: DEFAULT_NETWORK,
      currency: 'USDC',
      decimals: USDC_DECIMALS,
      // Choose with ?network=<id> on a quote, or a "network" field when buying.
      networks: networkSummaries(),
      note: 'Settlement is live on base-sepolia.',
    },
    review: {
      model: 'pay_for_review',
      window_hours: REVIEW_WINDOW_HOURS,
      escrow_contract: ESCROW_ADDRESS,
      escrow_chain: 'eip155:84532',
      curator_paid_for: 'a valid decision, accept or decline',
      decline_requires: { feedback_min_words: FEEDBACK_RULES.declineMinWords, fit_rating: `${FEEDBACK_RULES.fitMin}-${FEEDBACK_RULES.fitMax}` },
      accept_requires: { note_min_words: FEEDBACK_RULES.acceptMinWords },
      on_accept: 'the track is added to the curator-owned Spotify playlist',
      refunded_in_full_if: ['no decision within the window', 'the curator passes without reviewing'],
      feedback_proof: 'keccak256 of the feedback is recorded in the ReviewDecided event of the payout transaction',
      note: 'Payment buys a decision with feedback, not a placement. After the deadline anyone can call refund(review_id) on the contract.',
    },
    pricing: {
      ...serializePricing(DEFAULT_PRICING),
      note: 'Default. Each curator sets one flat review price per playlist: read GET /api/v1/playlists/{id} or a quote before paying. Snapshotted at payment, never repriced.',
    },
    cycles: {
      length_days: CYCLE_DAYS,
      review_slots_per_cycle: SPOTS_PER_CYCLE,
      waitlist_priority_hours: WAITLIST_PRIORITY_HOURS,
      note: 'A cycle is a fixed length with a fixed number of review slots. Slot numbers are ids, not playlist positions. When a cycle is full, its next cycle has a free waitlist.',
    },
    curator_selection: {
      filters: '/api/v1/playlists?genre=&vetted=1&ai_usage=',
      min_followers_for_vetted: MIN_CURATOR_FOLLOWERS,
      trust_signals: ['acceptance rate', 'median response time', 'expired share', 'feedback usefulness rated by paying artists', `share of accepted tracks still on the playlist after ${KEPT_AFTER_DAYS} days`],
      ai_policies: ['open', 'disclosed', 'no_generated', 'no_ai'],
    },
    endpoints: [
      { method: 'GET', path: '/api/v1/playlists', description: 'List playlists. Filters: ?genre=, ?vetted=1, ?ai_usage=.' },
      { method: 'GET', path: '/api/v1/playlists/{id}', description: 'Playlist detail: review price, genres, AI policy, vetting, curator record.' },
      {
        method: 'GET',
        path: '/api/v1/playlists/{id}/quote?next=1',
        description: 'Quote a review on the next free slot, with the curator record and the buy URL.',
      },
      {
        method: 'GET',
        path: '/api/v1/playlists/{id}/quote?next=1&pay_with=ETH&payer={wallet}',
        description:
          'Same quote, plus payment.funding: a Uniswap swap transaction (Trading API, exact output, Universal Router on Base Sepolia) that turns the wallet’s ETH into exactly the review price in USDC. Send it, then pay the 402.',
      },
      {
        method: 'POST',
        path: '/api/v1/playlists/{id}/spots/{n}',
        description:
          'Pay for a review. x402 gated; payTo is the escrow contract. Body { track_uri, ai_usage }. Returns a submission in pending_review with its deadline.',
      },
      {
        method: 'GET',
        path: '/api/v1/curators/{id}',
        description:
          "A curator's public record by id or wallet: acceptance, response time, money reviewed/released/refunded, recent reviews with escrow transactions, and how to recompute onchain. Rates only after 10 decided reviews.",
      },
      {
        method: 'POST',
        path: '/api/v1/playlists/{id}/waitlist',
        description:
          'Free. Only when the cycle is full. Body { wallet, track_uri, term? }. When the next cycle opens, waitlisted wallets have the first hours to buy, through x402, from that wallet.',
      },
      {
        method: 'GET',
        path: '/api/v1/playlists/{id}/waitlist?wallet=0x...',
        description: 'Waitlist counts, and that wallet\'s place in line and priority window.',
      },
      {
        method: 'GET',
        path: '/api/v1/submissions?payer=0x...',
        description: 'Every review this wallet paid for, newest first, each in the same shape as GET /api/v1/submissions/{id}.',
      },
      {
        method: 'GET',
        path: '/api/v1/submissions/{id}',
        description: 'Submission status, decision and feedback, deadline, and every escrow transaction. /api/v1/receipts/{id} is an alias.',
      },
      {
        method: 'POST',
        path: '/api/v1/submissions/{id}/funding',
        description: 'After paying with ETH: { "tx_hash": "0x…" } records the Uniswap swap that funded the payment. Checked onchain: ETH into the Universal Router, at least the price in USDC to the payer, shortly before the payment.',
      },
      {
        method: 'POST',
        path: '/api/v1/submissions/{id}/rate',
        description: 'The paying wallet rates the feedback 1-5, once: { usefulness, signature } over decision.rate.message.',
      },
      {
        method: 'POST',
        path: '/api/v1/submissions/{id}/complain',
        description:
          'The paying wallet reports a bad review, once, within 7 days of the decision: { reason: copy_paste|did_not_listen|off_topic|abusive, details?, signature } over decision.complain.message. Disagreeing with a decision is not a reason. Upheld complaints are refunded from Pitch402 fees and count against the curator.',
      },
      {
        method: 'GET',
        path: '/api/v1/stats',
        description: 'Platform totals for v3 reviews: decided, accepted, declined, refunded, USDC paid to curators and refunded to artists, median response hours, feedback ratings, complaints.',
      },
      {
        method: 'POST',
        path: '/api/v1/submissions/{id}/verify',
        description: 'Anyone. Is the accepted track on the curator playlist now? Feeds the public kept record; payment never depends on it.',
      },
      {
        method: 'POST',
        path: '/api/v1/submissions/{id}/accept',
        description: 'Curator only (Bearer session or agent key). { note, fit_rating? }. Pays the curator less the platform fee and adds the track to their playlist.',
      },
      {
        method: 'POST',
        path: '/api/v1/submissions/{id}/reject',
        description: 'Curator only. { feedback (20+ words), fit_rating 1-5 }. Pays the curator less the platform fee.',
      },
      {
        method: 'POST',
        path: '/api/v1/submissions/{id}/cancel',
        description: 'Curator only. Pass without reviewing; refunds the artist in full onchain and frees the slot.',
      },
      {
        method: 'GET',
        path: '/api/v1/curator/spotify/connect?playlist={id}',
        description:
          'Curator of this playlist only (Bearer), once. Authorizes Pitch402 to add accepted tracks to their own Spotify playlist and to read it daily for the kept record. Artists and agents never authorize Spotify.',
      },
      {
        method: 'GET',
        path: '/api/v1/curator/auth/nonce',
        description: 'Curator wallet sign-in, step 1: the Sign-In with Ethereum message fields and a one-time nonce.',
      },
      {
        method: 'POST',
        path: '/api/v1/curator/auth/verify',
        description: 'Curator wallet sign-in, step 2: { message, signature } returns a Bearer session token (7 days).',
      },
      { method: 'GET', path: '/api/v1/curator/submissions', description: "Curator's review queue. ?status= and ?playlist= filter it." },
      {
        method: 'PATCH',
        path: '/api/v1/curator/playlists/{id}',
        description: 'Curator edits name, review_price, genres and ai_policy. Changing payout_wallet needs a wallet session.',
      },
      {
        method: 'POST',
        path: '/api/v1/curator/keys',
        description: 'Mint an agent key so the curator\'s own agent can review submissions. Wallet session only.',
      },
    ],
    curator_auth: {
      scheme: 'Bearer',
      sign_in: 'EIP-4361 Sign-In with Ethereum, chain 84532',
      token_kinds: ['session (7 days)', 'agent key (until revoked)'],
      platform_fee_bps: fee.bps,
      platform_fee_source: fee.source,
    },
    getting_started: {
      method: 'GET',
      url: `${base}/api/v1/playlists/demo/quote?next=1`,
      description: 'Quote a review on the demo playlist, then POST to the returned next_action.url.',
    },
    honesty: [
      'Settlement is verified on Base Sepolia only.',
      'Curator-owned playlists only. Never Spotify editorial playlists.',
      'Payment buys a decision with feedback, never a guaranteed placement. The curator is paid the same to accept or decline.',
      'Reviews with no decision in time, or that the curator passes on, are refunded in full onchain.',
      'Nobody pays for how long a track stays on a playlist. Pitch402 records whether accepted tracks were kept, and moves no money for it.',
      'No stream counts or royalty figures. The Spotify Web API does not expose playlist-attributed plays.',
      'No guaranteed algorithmic streams.',
      storageBackend() === 'memory'
        ? 'This instance stores sales in memory. They are lost when it restarts, and it must not be run as more than one instance.'
        : 'Sales are stored in Postgres, and a unique index on (playlist, cycle, slot) makes selling one review slot twice impossible.',
    ],
  })
}
