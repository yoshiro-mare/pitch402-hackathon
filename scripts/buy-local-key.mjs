/**
 * Buy a review spot from a plain private key instead of the Privy agent wallet.
 * Testnet tool for exercising the escrow flow end to end.
 *
 *   node --env-file=.env.local scripts/buy-local-key.mjs --spot 52 [--base http://localhost:3000]
 *
 * Pays from BUYER_PRIVATE_KEY (falls back to DEPLOYER_PRIVATE_KEY).
 */
import { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } from '@x402/fetch'
import { registerExactEvmScheme } from '@x402/evm/exact/client'
import { privateKeyToAccount } from 'viem/accounts'

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}
const base = arg('base', 'http://localhost:3000').replace(/\/$/, '')
const spot = arg('spot', '52')
const track = arg('track', 'spotify:track:4cOdK2wGLETKBW3PvgPWqT')
const key = process.env.BUYER_PRIVATE_KEY || process.env.DEPLOYER_PRIVATE_KEY
if (!key) throw new Error('Set BUYER_PRIVATE_KEY')

const account = privateKeyToAccount(key)
const client = new x402Client()
client.setSpendControls({ maxAmountPerPayment: '$10' })
registerExactEvmScheme(client, { signer: account, networks: ['eip155:84532'] })
const pay = wrapFetchWithPayment(fetch, client)

console.log(`Buyer ${account.address}, spot ${spot}`)
const res = await pay(`${base}/api/v1/playlists/demo/spots/${spot}?term=cycle&network=base-sepolia`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ track_uri: track }),
})
const body = await res.json()
const header = res.headers.get('payment-response')
console.log('HTTP', res.status)
if (header) console.log('settlement', JSON.stringify(decodePaymentResponseHeader(header)))
console.log(JSON.stringify(res.ok ? { submission_id: body.submission_id, status: body.status, deadline: body.deadline, payer: body.payer } : body.error, null, 2))
