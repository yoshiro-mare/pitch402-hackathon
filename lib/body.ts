import { type NextRequest } from 'next/server'

/** Read a JSON object body. An empty body is {}; anything that is not a JSON object is null. */
export async function readJsonBody(req: NextRequest): Promise<Record<string, unknown> | null> {
  const raw = await req.text()
  if (!raw.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}
