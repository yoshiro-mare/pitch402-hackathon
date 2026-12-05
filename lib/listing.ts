/**
 * What an artist (or their agent) reads to pick a curator before paying:
 * vetting, genres, and the playlist's rule on AI-made music. See docs/CURATORS.md.
 */
import {
  AI_POLICIES,
  AI_USAGES,
  MAX_GENRES,
  MIN_CURATOR_FOLLOWERS,
  type AiPolicy,
  type AiUsage,
} from '@/config/pitch402.config'
import type { Playlist } from '@/lib/store'

/**
 * Curator vetting, as facts rather than a verdict. Ownership is proven when the
 * curator connects Spotify: Pitch402 refuses a playlist the connecting account
 * does not own. Followers come from the Spotify Web API.
 */
export function serializeVetting(playlist: Playlist) {
  const followers = playlist.spotifyFollowers
  return {
    spotify_connected: playlist.spotifyPlaylistId !== null,
    ownership_proven: playlist.spotifyPlaylistId !== null && playlist.spotifyOwnerId !== null,
    followers,
    min_followers: MIN_CURATOR_FOLLOWERS,
    meets_minimum: followers !== null && followers >= MIN_CURATOR_FOLLOWERS,
    note:
      'Followers is the one audience number the Spotify Web API exposes. Below the minimum the playlist is still listed and can sell reviews; this flag lets an agent filter it out.',
  }
}

export function isAiPolicy(value: unknown): value is AiPolicy {
  return typeof value === 'string' && (AI_POLICIES as string[]).includes(value)
}

const POLICY_NOTE: Record<AiPolicy, string> = {
  open: 'Any track. Stating AI use is optional.',
  disclosed: 'Any track, but the submission must state its AI use.',
  no_generated: 'No fully AI-generated tracks; AI-assisted is fine. The submission must state its AI use.',
  no_ai: 'Human-made tracks only. The submission must state its AI use.',
}

export function serializeAiPolicy(policy: AiPolicy) {
  return {
    policy,
    note: POLICY_NOTE[policy],
    submission_field: 'ai_usage: "none" | "assisted" | "generated"',
  }
}

/**
 * Read `ai_usage` from a buy body and check it against the playlist's policy,
 * before any payment is described. Returns the usage or why it is refused.
 */
export function checkAiUsage(
  policy: AiPolicy,
  raw: unknown,
): { usage: AiUsage } | { code: 'invalid_ai_usage' | 'ai_usage_required' | 'ai_policy_mismatch'; message: string } {
  if (raw !== undefined && raw !== null && (typeof raw !== 'string' || !(AI_USAGES as string[]).includes(raw))) {
    return { code: 'invalid_ai_usage', message: 'ai_usage must be one of none, assisted, generated' }
  }
  const usage = (raw ?? 'not_stated') as AiUsage
  if (policy === 'open') return { usage }
  if (usage === 'not_stated') {
    return { code: 'ai_usage_required', message: `This playlist asks every submission to state its AI use. ${POLICY_NOTE[policy]}` }
  }
  if (policy === 'no_ai' && usage !== 'none') {
    return { code: 'ai_policy_mismatch', message: `This curator only reviews human-made tracks. ${POLICY_NOTE[policy]}` }
  }
  if (policy === 'no_generated' && usage === 'generated') {
    return { code: 'ai_policy_mismatch', message: `This curator does not review fully AI-generated tracks. ${POLICY_NOTE[policy]}` }
  }
  return { usage }
}

/** Clean a curator's genre list: lowercase, trimmed, deduplicated, at most MAX_GENRES. */
export function parseGenres(raw: unknown): { genres: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'genres must be an array of strings, e.g. ["indie pop","lo-fi"]' }
  const out: string[] = []
  for (const g of raw) {
    if (typeof g !== 'string') return { error: 'every genre must be a string' }
    const clean = g.trim().toLowerCase().replace(/\s+/g, ' ')
    if (!clean) continue
    if (clean.length > 40) return { error: `genre "${clean.slice(0, 40)}…" is longer than 40 characters` }
    if (!out.includes(clean)) out.push(clean)
  }
  if (out.length > MAX_GENRES) return { error: `at most ${MAX_GENRES} genres` }
  return { genres: out }
}

/** Does this playlist match a ?genre= filter? Substring match, so "pop" finds "indie pop". */
export function matchesGenre(playlist: Playlist, genre: string | null): boolean {
  if (!genre) return true
  const q = genre.trim().toLowerCase()
  return playlist.genres.some((g) => g.includes(q))
}
