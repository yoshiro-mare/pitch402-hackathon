import { type NextRequest } from 'next/server'
import { baseUrl, json } from '@/lib/http'
import { issueNonce, siweParams } from '@/lib/curator'

export const dynamic = 'force-dynamic'

/**
 * Step 1 of wallet sign-in. Returns a one-time nonce (valid 10 minutes) and the
 * fields of the Sign-In with Ethereum message to sign. Build the message with
 * any EIP-4361 library (viem: createSiweMessage) using these fields, your
 * address and the nonce, sign it with personal_sign, then POST it to verify.
 */
export async function GET(req: NextRequest) {
  const base = baseUrl(req)
  const nonce = await issueNonce()
  return json({
    nonce,
    message: { ...siweParams(new URL(base).host, base), nonce },
    verify_url: `${base}/api/v1/curator/auth/verify`,
    note: 'Signing is free and sends no transaction.',
  })
}
