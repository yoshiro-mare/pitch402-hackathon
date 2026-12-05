/**
 * Let the buyer agent swap ETH into USDC through Uniswap before it pays.
 *
 *   node --env-file=.env.local agent/allow-uniswap.ts
 *
 * Adds one ALLOW rule to the agent wallet's Privy policy: send a transaction
 * to the Uniswap Universal Router 2.1.2 on Base Sepolia, carrying at most
 * PITCH402_AGENT_MAX_SWAP_ETH of native ETH (default 0.01). Every other rule
 * is left alone, and Privy still denies anything no rule allows: no other
 * contract, no other chain, no larger amount.
 *
 * The router is the only contract the rule names, and the server refuses to
 * hand out a swap aimed anywhere else (lib/uniswap.ts), so a tampered quote
 * fails closed in two places.
 */
import { parseEther } from 'viem'
import { env, optionalEnv, privyClient, UNIVERSAL_ROUTER } from './privy.ts'

const RULE_NAME = 'Swap ETH to USDC on Uniswap (Base Sepolia, Universal Router only)'

async function main() {
  const privy = privyClient()
  const maxEth = optionalEnv('PITCH402_AGENT_MAX_SWAP_ETH') ?? '0.01'
  const maxWei = parseEther(maxEth).toString()
  const wallet = await privy.wallets().get(env('PITCH402_AGENT_WALLET_ID'))
  const policyId = wallet.policy_ids?.[0]
  if (!policyId) throw new Error('The agent wallet has no policy. Run agent/setup-wallet.ts first.')

  const policy = await privy.policies().get(policyId)
  if (policy.rules.some((r) => r.name === RULE_NAME)) {
    console.log(`Rule "${RULE_NAME}" already exists. Nothing to change.`)
    return
  }
  await privy.policies().createRule(policyId, {
    name: RULE_NAME,
    method: 'eth_sendTransaction',
    action: 'ALLOW',
    conditions: [
      { field_source: 'ethereum_transaction', field: 'chain_id', operator: 'eq', value: '84532' },
      { field_source: 'ethereum_transaction', field: 'to', operator: 'eq', value: UNIVERSAL_ROUTER },
      { field_source: 'ethereum_transaction', field: 'value', operator: 'lte', value: maxWei },
    ],
  } as never)
  console.log(`Added rule "${RULE_NAME}" to policy ${policyId}: up to ${maxEth} ETH per swap.`)
  console.log('The wallet now needs a little Base Sepolia ETH (swap input plus gas): https://www.alchemy.com/faucets/base-sepolia')
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
