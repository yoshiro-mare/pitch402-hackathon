import { type NextRequest } from 'next/server'
import {
  DEFAULT_NETWORK,
  SPOTS_PER_CYCLE,
  USDC_DECIMALS,
  ESCROW_ADDRESS,
  REVIEW_WINDOW_HOURS,
  CYCLE_DAYS,
  TERM_CYCLES,
  WAITLIST_PRIORITY_HOURS,
} from '@/config/pitch402.config'
import { baseUrl, json } from '@/lib/http'
import { publicTerms, storageBackend } from '@/lib/store'
import { networkSummaries } from '@/lib/networks'
import { currentFee } from '@/lib/fees'

export const dynamic = 'force-dynamic'

// Served at /.well-known/agent.json via a rewrite in next.config.mjs.
export async function GET(req: NextRequest) {
  const base = baseUrl(req)
  const { tiers, termMultipliers } = publicTerms()
  // Read from the escrow contract (feeBps), not configuration.
  const fee = await currentFee()

  return json({
    name: 'Pitch402',
    description:
      'Agent-native paid playlist pitching. A curator opens a 100-spot playlist; an artist or agent buys a numbered spot with USDC and the track is added to the curator-owned Spotify playlist.',
    version: '0.1.0',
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
      note: 'Settlement is live on base-sepolia only. Other networks are advertised for coverage; a buy selecting one returns 402 settlement_unavailable_on_network.',
    },
    review: {
      model: 'refundable_review',
      window_hours: REVIEW_WINDOW_HOURS,
      escrow_contract: ESCROW_ADDRESS,
      escrow_chain: 'eip155:84532',
      note: 'Payment buys a review, not a guaranteed placement. USDC is held in escrow and released to the curator only when the track is verified on their playlist before the deadline; otherwise it is refunded to the paying wallet. After the deadline anyone can call refund(review_id) on the contract.',
    },
    pricing: {
      currency: 'USDC',
      spots_per_cycle: SPOTS_PER_CYCLE,
      tiers,
      term_multipliers: termMultipliers,
      note: 'Defaults. Each curator sets prices per playlist: read GET /api/v1/playlists/{id} or a quote before paying. Price is snapshotted at payment. A paid spot is never repriced.',
    },
    cycles: {
      length_days: CYCLE_DAYS,
      term_cycles: TERM_CYCLES,
      waitlist_priority_hours: WAITLIST_PRIORITY_HOURS,
      note: 'Cycles are a fixed length. A term runs from the cycle its placement is verified in to the end of the last cycle it covers; 3m and 1y placements keep their spot number across cycles. When a cycle is full, its next cycle has a free waitlist. Early removal by a curator is recorded on the submission, not refunded.',
    },
    endpoints: [
      { method: 'GET', path: '/api/v1/playlists', description: 'List open playlist cycles.' },
      { method: 'GET', path: '/api/v1/playlists/{id}', description: 'Playlist detail, tiers, sold spots.' },
      {
        method: 'GET',
        path: '/api/v1/playlists/{id}/quote?spot=N',
        description: 'Quote one spot. Returns the next free spot if that one is taken.',
      },
      {
        method: 'GET',
        path: '/api/v1/playlists/{id}/quote?next=1',
        description: 'Quote the next free spot.',
      },
      {
        method: 'POST',
        path: '/api/v1/playlists/{id}/spots/{n}',
        description:
          'Pay for a review of a spot. x402 gated; payTo is the escrow contract. Returns a submission in pending_review with its deadline.',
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
        path: '/api/v1/submissions/{id}',
        description: 'Submission status, deadline, and every escrow transaction. /api/v1/receipts/{id} is a v1 alias.',
      },
      {
        method: 'POST',
        path: '/api/v1/submissions/{id}/verify',
        description:
          'Anyone. Reads the curator playlist and releases the escrow if the track is on it. On a placed submission it runs a term check instead: is the track still there?',
      },
      {
        method: 'POST',
        path: '/api/v1/submissions/{id}/accept',
        description: 'Curator of this playlist only (Bearer session or agent key). Adds the track to the playlist, verifies it, releases the escrow less the platform fee.',
      },
      {
        method: 'POST',
        path: '/api/v1/submissions/{id}/reject',
        description: 'Curator of this playlist only (Bearer session or agent key). Refunds the artist onchain and frees the spot.',
      },
      {
        method: 'GET',
        path: '/api/v1/curator/spotify/connect?playlist={id}',
        description:
          'Curator of this playlist only (Bearer), once. Authorizes Pitch402 to add accepted tracks to their own Spotify playlist and to read it back for verification. Artists and agents never authorize Spotify.',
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
        description: 'Curator edits name, tier prices and term multipliers. Changing payout_wallet needs a wallet session.',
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
      description: 'Quote the next free spot on the demo cycle, then POST to the returned next_action.url.',
    },
    honesty: [
      'Settlement is verified on Base Sepolia only. HashKey Chain Testnet is listed for network coverage; no facilitator is confirmed for it.',
      'Curator-owned playlists only. Never Spotify editorial playlists.',
      'Payment buys a review, never a guaranteed placement. Rejected and expired reviews are refunded in full onchain.',
      'The curator is paid only after Pitch402 reads the track back from their playlist. Never on our own record of having added it.',
      'No stream counts or royalty figures. The Spotify Web API does not expose playlist-attributed plays.',
      'No guaranteed algorithmic streams.',
      storageBackend() === 'memory'
        ? 'This instance stores sales in memory. They are lost when it restarts, and it must not be run as more than one instance.'
        : 'Sales are stored in Postgres, and a unique constraint on (playlist, cycle, spot) makes selling one spot twice impossible.',
    ],
  })
}
