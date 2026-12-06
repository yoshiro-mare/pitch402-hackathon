/**
 * The buyer agent. It quotes a review, pays the 402 into escrow, and prints the submission.
 *
 *   node --env-file=.env.local agent/buy-spot.ts --track spotify:track:4cOdK2wGLETKBW3PvgPWqT
 *   node --env-file=.env.local agent/buy-spot.ts --playlist demo --ai-usage assisted --track <uri>
 *   node --env-file=.env.local agent/buy-spot.ts --pay-with ETH --track <uri>
 *
 * --pay-with ETH: pay in ETH. The quote then carries a Uniswap swap (exact
 * output) that puts exactly the price in USDC in this wallet, whatever USDC it
 * already holds; the agent sends it, waits for it, and pays the 402 as
 * usual. The review is still priced and escrowed in USDC.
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
import { createPublicClient, http, parseEther, toHex, type Hex } from 'viem'
import { baseSepolia } from 'viem/chains'
import { BASE_SEPOLIA_CAIP2, UNIVERSAL_ROUTER, env, optionalEnv, payingClient, privyClient } from './privy.ts'

const AI_USAGES = ['none', 'assisted', 'generated'] as const

type Args = {
  baseUrl: string
  playlist: string
  track: string
  aiUsage: string
  payWith: string | null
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
    // Hold ETH instead of USDC: swap through Uniswap first. USDC (or nothing) means no swap.
    payWith: (flag('pay-with') ?? optionalEnv('PITCH402_PAY_WITH'))?.toUpperCase() ?? null,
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
  const payWith = args.payWith && args.payWith !== 'USDC' ? args.payWith : null
  const quoteUrl =
    `${args.baseUrl}/api/v1/playlists/${args.playlist}/quote?next=1&network=base-sepolia&track_uri=${encodeURIComponent(args.track)}` +
    (payWith ? `&pay_with=${payWith}&payer=${address}` : '')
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

  const privy = privyClient()

  // Step 1b (optional): fund. Swap ETH into exactly the price in USDC through Uniswap.
  const swapHash = payWith ? await fundWithUniswap(privy, walletId, quote.payment?.funding) : null

  // Step 2: pay. wrapFetchWithPayment does the 402 dance — the first request
  // comes back 402 with payment requirements, the Privy wallet signs an
  // EIP-3009 authorization for exactly that amount, the request is retried
  // with the payment header, and the facilitator settles it into escrow.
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
  if (swapHash) await recordFunding(body.submission_url, swapHash)
  console.log(`  once decided, rate the feedback: npm run agent:rate -- --submission ${body.submission_id} --usefulness <1-5>`)
}

/**
 * Tell the server which Uniswap swap funded this payment, so the receipt says
 * "paid with ETH". The server checks the swap onchain; it needs the settled
 * payer, so retry for a few seconds while settlement lands.
 */
async function recordFunding(submissionUrl: string, hash: string) {
  for (let attempt = 0; attempt < 6; attempt++) {
    await new Promise((r) => setTimeout(r, 3000))
    const res = await fetch(`${submissionUrl}/funding`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tx_hash: hash }),
    })
    if (res.ok) {
      const sub = (await res.json()) as Record<string, any>
      console.log(`  paid with ${sub.payment?.funding?.amount_in} ETH, swapped on Uniswap (recorded on the receipt)`)
      return
    }
    const err = (await res.json().catch(() => null)) as Record<string, any> | null
    if (err?.error?.code !== 'payment_not_settled' && err?.error?.code !== 'swap_not_found') {
      console.log(`  swap not recorded on the receipt: ${err?.error?.message ?? res.status}`)
      return
    }
  }
  console.log('  swap not recorded on the receipt yet: the payment had not settled. The payment itself is fine.')
}

/**
 * Send the Uniswap swap the quote handed back, from the agent's Privy wallet.
 * Checked here as well as by the wallet policy: Universal Router only, Base
 * Sepolia only, ETH value under the cap. Waits for the receipt so the USDC is
 * in the wallet before the 402 is signed.
 */
async function fundWithUniswap(privy: ReturnType<typeof privyClient>, walletId: string, funding: Record<string, any> | undefined): Promise<string | null> {
  if (!funding?.available) {
    throw new Error(`Uniswap funding unavailable: ${funding?.reason ?? 'no funding block in the quote'}${funding?.detail ? ` (${funding.detail})` : ''}`)
  }
  if (!funding.needed) {
    console.log(`Funding ${funding.message}`)
    return null
  }
  const tx = funding.transaction as { to: string; data: Hex; value: string; chain_id: number }
  const maxWei = parseEther(optionalEnv('PITCH402_AGENT_MAX_SWAP_ETH') ?? '0.01')
  if (tx.to.toLowerCase() !== UNIVERSAL_ROUTER.toLowerCase()) throw new Error(`Refusing swap to ${tx.to}: not the Universal Router`)
  if (tx.chain_id !== 84532) throw new Error(`Refusing swap on chain ${tx.chain_id}`)
  if (BigInt(tx.value) > maxWei) throw new Error(`Refusing swap of ${tx.value} wei: above PITCH402_AGENT_MAX_SWAP_ETH`)

  console.log(`Funding swap ${funding.amount_in.formatted} ${funding.amount_in.symbol} -> ${Number(funding.usdc_out_atomic) / 1e6} USDC on Uniswap`)
  if (funding.route) console.log(`        route ${funding.route}`)
  const sent = await privy.wallets().ethereum().sendTransaction(walletId, {
    caip2: BASE_SEPOLIA_CAIP2,
    params: {
      transaction: {
        to: tx.to,
        data: tx.data,
        value: toHex(BigInt(tx.value)),
        chain_id: 84532,
      },
    },
  } as never)
  const reader = createPublicClient({ chain: baseSepolia, transport: http(optionalEnv('BASE_SEPOLIA_RPC_URL') ?? 'https://sepolia.base.org') })
  const receipt = await reader.waitForTransactionReceipt({ hash: sent.hash as Hex })
  if (receipt.status !== 'success') throw new Error(`Uniswap swap reverted: https://sepolia.basescan.org/tx/${sent.hash}. Re-run to re-quote.`)
  console.log(`        swapped https://sepolia.basescan.org/tx/${sent.hash}`)
  console.log()
  return sent.hash
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
