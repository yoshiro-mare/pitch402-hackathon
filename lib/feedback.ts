/**
 * What makes a curator's decision valid, and the hash that proves it onchain.
 * See docs/REVIEWS.md.
 *
 * The artist pays for a decision with real reasons, not a template. A decline
 * needs FEEDBACK_RULES.declineMinWords words and a fit rating; an accept needs
 * a short note. A decision that does not meet the rules is refused before any
 * money moves, so a curator is never paid for an empty "no".
 *
 * The exact text is hashed into PitchEscrow.decide(id, accepted, feedbackHash).
 * Anyone holding the submission can rebuild the preimage below and check that
 * the feedback they read is the feedback the curator committed to when paid.
 */
import { keccak256, toBytes } from 'viem'
import { DUPLICATE_FEEDBACK, FEEDBACK_RULES } from '@/config/pitch402.config'

export type DecisionInput = { accepted: boolean; text: string; fitRating: number | null }

export function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length
}

/**
 * Validate a decision from a request body. Returns the cleaned decision or a
 * message saying exactly what is missing, so a curator (or their agent) can fix it.
 */
export function parseDecision(
  accepted: boolean,
  body: Record<string, unknown>,
): { decision: DecisionInput } | { error: string; rules: typeof FEEDBACK_RULES } {
  // `reason` was the v2 field for a rejection note; accept it as an alias.
  const raw = body.feedback ?? body.note ?? body.reason
  const text = typeof raw === 'string' ? raw.trim().replace(/\r\n/g, '\n') : ''
  const fitRaw = body.fit_rating ?? body.fitRating
  let fitRating: number | null = null
  if (fitRaw !== undefined && fitRaw !== null) {
    if (typeof fitRaw !== 'number' || !Number.isInteger(fitRaw) || fitRaw < FEEDBACK_RULES.fitMin || fitRaw > FEEDBACK_RULES.fitMax) {
      return { error: `fit_rating must be a whole number from ${FEEDBACK_RULES.fitMin} to ${FEEDBACK_RULES.fitMax}`, rules: FEEDBACK_RULES }
    }
    fitRating = fitRaw
  }
  if (text.length > FEEDBACK_RULES.maxChars) {
    return { error: `feedback is longer than ${FEEDBACK_RULES.maxChars} characters`, rules: FEEDBACK_RULES }
  }
  const words = wordCount(text)
  if (accepted) {
    if (words < FEEDBACK_RULES.acceptMinWords) {
      return {
        error: `accepting needs a short note to the artist: at least ${FEEDBACK_RULES.acceptMinWords} words in "note" (got ${words})`,
        rules: FEEDBACK_RULES,
      }
    }
  } else {
    if (words < FEEDBACK_RULES.declineMinWords) {
      return {
        error: `declining needs written reasons the artist can use: at least ${FEEDBACK_RULES.declineMinWords} words in "feedback" (got ${words})`,
        rules: FEEDBACK_RULES,
      }
    }
    if (fitRating === null) {
      return {
        error: `declining needs a fit_rating from ${FEEDBACK_RULES.fitMin} (not a fit) to ${FEEDBACK_RULES.fitMax} (perfect fit)`,
        rules: FEEDBACK_RULES,
      }
    }
  }
  return { decision: { accepted, text, fitRating } }
}

/**
 * The exact string hashed onchain. Keys in fixed order, JSON-encoded, so any
 * client can rebuild it from the submission's public fields.
 */
export function feedbackPreimage(submissionId: string, d: DecisionInput): string {
  return JSON.stringify({
    v: 3,
    submission_id: submissionId,
    accepted: d.accepted,
    fit_rating: d.fitRating,
    feedback: d.text,
  })
}

export function feedbackHash(submissionId: string, d: DecisionInput): `0x${string}` {
  return keccak256(toBytes(feedbackPreimage(submissionId, d)))
}

/** The message the paying wallet signs to rate the feedback it received. */
export function ratingMessage(submissionId: string, usefulness: number): string {
  return `Pitch402: I rate the feedback on submission ${submissionId} as ${usefulness} out of 5.`
}

// --- copy-paste guard ------------------------------------------------------------

function shingles(text: string, size: number = DUPLICATE_FEEDBACK.shingle): Set<string> {
  const words = text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
  const out = new Set<string>()
  for (let i = 0; i + size <= words.length; i++) out.add(words.slice(i, i + size).join(' '))
  return out
}

/** Jaccard similarity of two texts' word 3-grams, 0 (nothing shared) to 1 (same words, same order). */
export function similarity(a: string, b: string): number {
  const x = shingles(a)
  const y = shingles(b)
  if (x.size === 0 || y.size === 0) return 0
  let shared = 0
  for (const s of x) if (y.has(s)) shared += 1
  return shared / (x.size + y.size - shared)
}

/**
 * The closest earlier feedback this text nearly repeats, or null. Texts shorter
 * than DUPLICATE_FEEDBACK.minWords are not compared: a short "Great track,
 * added" is a fair thing to say twice.
 */
export function findNearDuplicate(
  text: string,
  earlier: { id: string; text: string }[],
): { id: string; similarity: number } | null {
  if (wordCount(text) < DUPLICATE_FEEDBACK.minWords) return null
  let best: { id: string; similarity: number } | null = null
  for (const e of earlier) {
    if (wordCount(e.text) < DUPLICATE_FEEDBACK.minWords) continue
    const s = similarity(text, e.text)
    if (s >= DUPLICATE_FEEDBACK.threshold && (!best || s > best.similarity)) best = { id: e.id, similarity: s }
  }
  return best
}

// --- complaints ------------------------------------------------------------------

export const COMPLAINT_REASONS = [
  { id: 'copy_paste', label: 'Copy-pasted or template feedback' },
  { id: 'did_not_listen', label: 'The feedback shows they did not listen' },
  { id: 'off_topic', label: 'Incoherent, or about another track' },
  { id: 'abusive', label: 'Abusive or offensive' },
] as const

export type ComplaintReasonId = (typeof COMPLAINT_REASONS)[number]['id']

export function isComplaintReason(v: unknown): v is ComplaintReasonId {
  return typeof v === 'string' && COMPLAINT_REASONS.some((r) => r.id === v)
}

export function complaintReasonLabel(id: string): string {
  return COMPLAINT_REASONS.find((r) => r.id === id)?.label ?? id
}

/** The message the paying wallet signs to report a review. */
export function complaintMessage(submissionId: string, reason: string): string {
  return `Pitch402: I report the review on submission ${submissionId}: ${reason}.`
}
