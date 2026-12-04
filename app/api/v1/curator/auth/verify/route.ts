import { type NextRequest } from 'next/server'
import { baseUrl, error, json } from '@/lib/http'
import { AuthError, serializeCurator, signIn } from '@/lib/curator'

export const dynamic = 'force-dynamic'

/**
 * Step 2 of wallet sign-in. Body: { "message": "<SIWE message>", "signature": "0x..." }.
 * Returns a session token for `Authorization: Bearer`, valid 7 days. The first
 * sign-in from a wallet creates the curator account.
 */
export async function POST(req: NextRequest) {
  let body: { message?: unknown; signature?: unknown }
  try {
    body = await req.json()
  } catch {
    return error(400, 'invalid_body', 'Send JSON: { "message": "...", "signature": "0x..." }')
  }
  if (typeof body.message !== 'string' || typeof body.signature !== 'string' || !body.signature.startsWith('0x')) {
    return error(400, 'invalid_body', 'Send JSON: { "message": "...", "signature": "0x..." }')
  }
  const base = baseUrl(req)
  try {
    const session = await signIn({
      message: body.message,
      signature: body.signature as `0x${string}`,
      host: new URL(base).host,
    })
    return json({
      token: session.token,
      token_type: 'Bearer',
      expires_at: session.expiresAt,
      curator: serializeCurator(session.curator),
      links: { me: `${base}/api/v1/curator/me`, submissions: `${base}/api/v1/curator/submissions` },
    })
  } catch (err) {
    if (err instanceof AuthError) return error(err.status, err.code, err.message)
    throw err
  }
}
