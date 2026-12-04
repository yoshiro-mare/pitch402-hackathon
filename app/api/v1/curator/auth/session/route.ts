import { type NextRequest } from 'next/server'
import { json } from '@/lib/http'
import { authenticate, revokeCurrent, unauthorized } from '@/lib/curator'

export const dynamic = 'force-dynamic'

/** Sign out: revokes the token this request is made with (a session or an agent key). */
export async function DELETE(req: NextRequest) {
  const auth = await authenticate(req)
  if (!auth) return unauthorized()
  await revokeCurrent(auth)
  return json({ revoked: auth.kind !== 'admin' })
}
