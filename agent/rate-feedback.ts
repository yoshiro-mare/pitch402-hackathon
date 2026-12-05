/**
 * The buyer agent rates the feedback it paid for, once, 1 (useless) to 5 (very useful).
 *
 *   node --env-file=.env.local agent/rate-feedback.ts --submission rcpt_… --usefulness 4
 *
 * It reads the submission, signs the exact message the API asks for
 * (decision.rate.message) with the Privy agent wallet that paid, and posts it.
 * Only the paying wallet can rate, so no login is needed. The wallet's policy
 * must allow this one message shape: run agent/allow-rating.ts once.
 */
import { createViemAccount } from '@privy-io/node/viem'
import type { Hex } from 'viem'
import { env, optionalEnv, privyClient } from './privy.ts'

function flag(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : null
}

async function main() {
  const base = (flag('base-url') ?? optionalEnv('PITCH402_BASE_URL') ?? 'http://localhost:3000').replace(/\/$/, '')
  const id = flag('submission')
  const usefulness = Number(flag('usefulness'))
  if (!id) throw new Error('--submission rcpt_… is required')
  if (!Number.isInteger(usefulness) || usefulness < 1 || usefulness > 5) throw new Error('--usefulness must be 1 to 5')

  const sub = await (await fetch(`${base}/api/v1/submissions/${id}`)).json()
  const rate = sub.decision?.rate
  if (!rate) {
    throw new Error(
      sub.decision?.artist_rating
        ? `Already rated ${sub.decision.artist_rating}/5.`
        : `Nothing to rate yet: status is ${sub.status}.`,
    )
  }
  const message = String(rate.message).replace('<usefulness>', String(usefulness))
  const account = createViemAccount(privyClient(), {
    walletId: env('PITCH402_AGENT_WALLET_ID'),
    address: env('PITCH402_AGENT_ADDRESS') as Hex,
  })
  const signature = await account.signMessage({ message })

  const res = await fetch(rate.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ usefulness, signature }),
  })
  const body = await res.json()
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(body.error ?? body)}`)
  console.log(`Rated the feedback on ${id}: ${body.decision?.artist_rating}/5 at ${body.decision?.artist_rated_at}`)
  console.log(`  signed by ${account.address}: "${message}"`)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
