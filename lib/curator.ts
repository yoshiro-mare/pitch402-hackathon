import { timingSafeEqual } from 'node:crypto'
import type { NextRequest } from 'next/server'

/**
 * Curator authorization for accept and reject.
 *
 * Temporary: one shared token from PITCH402_CURATOR_TOKEN, sent as
 * `Authorization: Bearer <token>`. Curator accounts with a token per playlist
 * replace this in step 2. Unset means no one can act as curator.
 */
export function isCurator(req: NextRequest): boolean {
  const expected = process.env.PITCH402_CURATOR_TOKEN?.trim()
  if (!expected) return false
  const header = req.headers.get('authorization') ?? ''
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
