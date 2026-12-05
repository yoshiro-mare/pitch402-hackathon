/**
 * The buyer agent. It quotes a review, pays the 402 into escrow, and prints the submission.
 *
 *   node --env-file=.env.local agent/buy-spot.ts --track spotify:track:4cOdK2wGLETKBW3PvgPWqT
 *   node --env-file=.env.local agent/buy-spot.ts --playlist demo --ai-usage assisted --track <uri>
 *
 * What it buys is a review, not a placement: within the deadline the curator
 * accepts (the track is added to their own Spotify playlist) or declines with
 * written feedback, and is paid either way. No decision, or a pass, refunds
 * this wallet in full.
 *
 * Nothing here knows Pitch402's pricing, inventory, or config. It reads a URL,
 * gets told what a review costs and where to pay, and pays. That is the whole
 * point of the agent-first API: the only shared vocabulary is HTTP 402.
 *
 * The wallet is a Privy agent wallet with a policy attached (agent/setup-wallet.ts).
 * There are two independent caps on what this can spend:
 *   1. client-side, via x402 spend controls — a bad quote is refused before signing
 *   2. server-side, via the Privy policy — a signature is refused inside the enclave
 * Only the second one survives a compromised agent, which is why both exist.
 */
import { wrapFetchWithPayment, decodePaymentResponseHeader } from '@x402/fetch'
import type { Hex } from 'viem'
import { env, optionalEnv, payingClient, privyClient } from './privy.ts'

const AI_USAGES = ['none', 'assisted', 'generated'] as const

type Args = {
  baseUrl: string
  playlist: string
  track: string
  aiUsage: string
}

function parseArgs(argv: string[]): Args {
  const flag = (name: string): string | null => {
    const i = argv.indexOf(`--${name}`)
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null
  }
  if (flag('spot') || flag('term') || flag('tier')) {
    console.error('--spot, --term and --tier were removed: every review costs the same, so the script always quotes ?next=1.')
  }
  return {
    baseUrl: (flag('base-url') ?? optionalEnv('PITCH402_BASE_URL') ?? 'http://localhost:3000').replace(/\/$/, ''),
    playlist: flag('playlist') ?? 'demo',
    track: flag('track') ?? 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
    // Say how the track was made. A playlist's AI policy can refuse it, before any payment.
    aiUsage: flag('ai-usage') ?? optionalEnv('PITCH402_AI_USAGE') ?? 'none',
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!(AI_USAGES as readonly string[]).includes(args.aiUsage)) {
    console.error(`--ai-usage must be one of ${AI_USAGES.join(', ')} (got "${args.aiUsage}")`)
    process.exit(1)
  }
  const walletId = env('PITCH402_AGENT_WALLET_ID')
  const address = env('PITCH402_AGENT_ADDRESS') as Hex
  const maxUsdc = optionalEnv('PITCH402_AGENT_MAX_USDC') ?? '10'

  // Step 1: quote. Free and unauthenticated. It names the price of one review
  // and the URL to pay at, so the agent never guesses either.
  const quoteUrl = `${args.baseUrl}/api/v1/playlists/${args.playlist}/quote?next=1&network=base-sepolia&track_uri=${encodeURIComponent(args.track)}`
  const quoteRes = await fetch(quoteUrl)
  const quote = (await quoteRes.json()) as Record<string, any>

  if (!quoteRes.ok || quote.available === false) {
    console.error(`No review to buy: ${quote.reason ?? quote.error?.code ?? quoteRes.status}`)
    console.error(JSON.stringify(quote, null, 2))
    process.exit(1)
  }

  const trust = quote.curator_trust
  console.log(`Quote   playlist ${args.playlist}, review slot ${quote.spot} (an id, not a playlist position)`)
  console.log(`Price   ${quote.price.amount} ${quote.price.currency} for one review (${quote.price.amount_atomic} atomic)`)
  if (quote.track) console.log(`Track   ${quote.track.name} by ${quote.track.artist}`)
  console.log(`AI      policy ${quote.ai_policy?.policy ?? 'unknown'}, this track: ${args.aiUsage}`)
  if (trust?.counts) {
    console.log(
      `Curator ${trust.label}: ${trust.counts.accepted} accepted, ${trust.counts.rejected} declined, ${trust.counts.expired_without_decision} expired`,
    )
  }
  console.log(`Wallet  ${address}`)
  console.log()

  // Step 2: pay. wrapFetchWithPayment does the 402 dance — the first request
  // comes back 402 with payment requirements, the Privy wallet signs an
  // EIP-3009 authorization for exactly that amount, the request is retried
  // with the payment header, and the facilitator settles it into escrow.
  const privy = privyClient()
  const client = payingClient({ privy, walletId, address, maxUsdc })
  const fetchWithPayment = wrapFetchWithPayment(fetch, client)

  const res = await fetchWithPayment(quote.next_action.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ track_uri: args.track, ai_usage: args.aiUsage, buyer: `privy:${address}` }),
  })

  const body = (await res.json()) as Record<string, any>
  if (!res.ok) {
    console.error(`Buy failed (${res.status})`)
    console.error(JSON.stringify(body, null, 2))
    process.exit(1)
  }

  // Settlement finishes after the response, so the transaction hash arrives in
  // this header rather than in the JSON body.
  const paymentHeader = res.headers.get('payment-response')
  const settlement = paymentHeader ? decodePaymentResponseHeader(paymentHeader) : null

  console.log(`Paid for a review on "${body.playlist_name}" (cycle ${body.cycle}, slot ${body.slot ?? body.spot})`)
  console.log(`  paid      ${body.amount_paid} ${body.currency}, held in escrow`)
  console.log(`  track     ${body.track_uri} (AI use: ${body.ai_usage ?? args.aiUsage})`)
  console.log(`  status    ${body.status}: ${body.status_note}`)
  console.log(`  deadline  ${body.deadline}`)
  console.log(`            accept: the track is added to the curator's playlist; decline: written feedback and a fit rating.`)
  console.log(`            The curator is paid either way. No decision by then refunds ${body.payer} in full.`)
  console.log(`  track it  ${body.submission_url}`)
  if (settlement && (settlement as any).transaction) {
    console.log(`  payment   https://sepolia.basescan.org/tx/${(settlement as any).transaction}`)
  }
  console.log(`  once decided, rate the feedback: POST ${body.submission_url}/rate {"usefulness":1-5,"signature":"<personal_sign by ${address}>"}`)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
