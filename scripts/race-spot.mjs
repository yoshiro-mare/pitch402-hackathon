/**
 * Concurrency proof for the one-buyer-per-spot rule, with real x402 payments.
 *
 * Every buyer signs a real USDC payment for the SAME spot first, then all the
 * paid requests are fired at once. Exactly one must get 201; every other one
 * must get 409 spot_taken AND must not be charged, because x402 only settles
 * after the handler succeeds. The script checks both, onchain.
 *
 *   node --env-file=.env.local scripts/race-spot.mjs --keys-file <file> [--base URL] [--spot N]
 *
 * <file> holds one "<address> <private key>" per line, each wallet holding
 * Base Sepolia USDC. DEPLOYER_PRIVATE_KEY joins the race too when set.
 * Testnet only.
 */
import { readFileSync } from 'node:fs'
import { x402Client, x402HTTPClient } from '@x402/fetch'
import { registerExactEvmScheme } from '@x402/evm/exact/client'
import { createPublicClient, http, parseAbi } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { baseSepolia } from 'viem/chains'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const base = arg('base', 'http://localhost:3000').replace(/\/$/, '')
const playlist = arg('playlist', 'demo')
const TRACK = 'spotify:track:4cOdK2wGLETKBW3PvgPWqT'
const USDC = '0x036CbD53842c5426634e7929541eC2318f3dCF7e'

const keys = []
const file = arg('keys-file', null)
if (file) {
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const key = line.trim().split(/\s+/)[1]
    if (key) keys.push(key)
  }
}
if (process.env.DEPLOYER_PRIVATE_KEY) keys.push(process.env.DEPLOYER_PRIVATE_KEY)
if (keys.length < 2) throw new Error('Need at least two funded buyer keys')

const chain = createPublicClient({ chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC_URL || undefined) })
const balanceOf = (address) =>
  chain.readContract({ address: USDC, abi: parseAbi(['function balanceOf(address) view returns (uint256)']), functionName: 'balanceOf', args: [address] })

async function pickSpot() {
  if (arg('spot')) return Number(arg('spot'))
  const res = await fetch(`${base}/api/v1/playlists/${playlist}/quote?next=1`)
  const body = await res.json()
  return body.spot ?? body.next_free_spot
}

const spot = await pickSpot()
const url = `${base}/api/v1/playlists/${playlist}/spots/${spot}?term=cycle&network=base-sepolia`
const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ track_uri: TRACK }) }

// Phase 1: every buyer gets the 402 and signs a payment, without sending it.
const buyers = await Promise.all(
  keys.map(async (key, i) => {
    const account = privateKeyToAccount(key)
    const client = new x402Client()
    client.setSpendControls({ maxAmountPerPayment: '$10' })
    registerExactEvmScheme(client, { signer: account, networks: ['eip155:84532'] })
    const http402 = new x402HTTPClient(client)
    const challenge = await fetch(url, init)
    if (challenge.status !== 402) throw new Error(`buyer ${i + 1}: expected 402, got ${challenge.status}`)
    const required = http402.getPaymentRequiredResponse((h) => challenge.headers.get(h), await challenge.json())
    const payload = await http402.createPaymentPayload(required)
    return { n: i + 1, address: account.address, headers: http402.encodePaymentSignatureHeader(payload), before: await balanceOf(account.address) }
  }),
)

console.log(`racing ${buyers.length} signed payments at spot ${spot} (${base})\n`)

// Phase 2: fire every paid request at once.
const results = await Promise.all(
  buyers.map(async (b) => {
    const started = Date.now()
    const res = await fetch(url, { ...init, headers: { ...init.headers, ...b.headers } })
    const body = await res.json().catch(() => ({}))
    return { ...b, status: res.status, ms: Date.now() - started, code: body.error?.code ?? null, id: body.submission_id ?? null }
  }),
)

// Give the chain a moment, then see who actually paid.
await new Promise((r) => setTimeout(r, 4000))
for (const r of results) r.charged = r.before - (await balanceOf(r.address))

for (const r of results) {
  const outcome = r.id ? `won, submission ${r.id}` : (r.code ?? 'no detail')
  console.log(`  buyer ${r.n} ${r.address}  HTTP ${r.status}  ${String(r.ms).padStart(5)}ms  charged ${Number(r.charged) / 1e6} USDC  ${outcome}`)
}

const winners = results.filter((r) => r.status === 201)
const losers = results.filter((r) => r.status === 409 && r.code === 'spot_taken')
const losersCharged = losers.filter((r) => r.charged > 0n)
const ok = winners.length === 1 && losers.length === results.length - 1 && losersCharged.length === 0 && winners[0].charged > 0n

console.log(`\nwinners: ${winners.length}   refused as spot_taken: ${losers.length}   losers charged: ${losersCharged.length}`)
console.log(ok ? 'PASS  one buyer got the spot and paid; nobody else was charged' : 'FAIL')
process.exit(ok ? 0 : 1)
