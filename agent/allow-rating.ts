/**
 * Let the buyer agent rate the feedback it paid for.
 *
 *   node --env-file=.env.local agent/allow-rating.ts
 *
 * After a curator decides, the paying wallet may rate the feedback 1-5 by
 * signing (personal_sign) exactly:
 *   "Pitch402: I rate the feedback on submission {id} as {n} out of 5."
 *
 * The agent wallet's policy denies every method no rule allows, so without this
 * rule Privy refuses that signature (found in the first v3 run on 2026-12-05).
 * The rule is as narrow as Privy allows: personal_sign only, only for messages
 * that start with the rating prefix and are short. Such a message cannot be a
 * Sign-In with Ethereum login (those start with a domain) and moves no funds.
 * The payment rule is not touched. Safe to run twice.
 */
import { env, privyClient } from './privy.ts'

export const RATING_PREFIX = 'Pitch402: I rate the feedback on submission '
const RULE_NAME = 'Rate Pitch402 feedback (rating text only)'

async function main() {
  const privy = privyClient()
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
    method: 'personal_sign',
    action: 'ALLOW',
    conditions: [
      { field_source: 'message', field: 'content', operator: 'starts_with', value: RATING_PREFIX },
      // The real message is about 110 bytes; this keeps the rule from signing anything long.
      { field_source: 'message', field: 'byte_length', operator: 'lte', value: '160' },
    ],
  } as never)
  console.log(`Added rule "${RULE_NAME}" to policy ${policyId}.`)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
