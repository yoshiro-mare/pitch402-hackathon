/**
 * Point the buyer agent's Privy policy at the escrow contract.
 *
 *   node --env-file=.env.local agent/allow-escrow.ts
 *
 * The policy only lets the agent sign USDC transfers to one address. In v1
 * that was PITCH402_PAY_TO; in v2 buyers pay the PitchEscrow contract, so the
 * `to` condition is moved to PITCH402_ESCROW_ADDRESS. Every other condition
 * (Base Sepolia only, real USDC only, per-payment ceiling) is left as it was.
 */
import { env, privyClient } from './privy.ts'

async function main() {
  const escrow = env('PITCH402_ESCROW_ADDRESS')
  if (!/^0x[0-9a-fA-F]{40}$/.test(escrow)) throw new Error(`PITCH402_ESCROW_ADDRESS is not an address: ${escrow}`)
  const privy = privyClient()
  const wallet = await privy.wallets().get(env('PITCH402_AGENT_WALLET_ID'))
  const policyId = wallet.policy_ids?.[0]
  if (!policyId) throw new Error('The agent wallet has no policy. Run agent/setup-wallet.ts first.')

  const policy = await privy.policies().get(policyId)
  let updated = 0
  for (const rule of policy.rules) {
    // Only the payment rule (an EIP-3009 signature). The Uniswap rule also has
    // a `to` condition, the Universal Router, and must keep it.
    if (rule.method !== 'eth_signTypedData_v4') continue
    const conditions = rule.conditions as { field?: string; value?: unknown }[]
    const to = conditions.find((c) => c.field === 'to')
    if (!to || !rule.id) continue
    if (String(to.value).toLowerCase() === escrow.toLowerCase()) {
      console.log(`Rule "${rule.name}" already pays the escrow.`)
      continue
    }
    const before = to.value
    to.value = escrow
    await privy.policies().updateRule(rule.id, {
      policy_id: policyId,
      name: rule.name,
      method: rule.method,
      action: rule.action,
      conditions: rule.conditions,
    } as never)
    console.log(`Rule "${rule.name}": to ${before} -> ${escrow}`)
    updated += 1
  }
  console.log(updated ? 'Policy updated.' : 'Nothing to change.')
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
