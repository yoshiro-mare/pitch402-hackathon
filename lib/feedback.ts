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
import { FEEDBACK_RULES } from '@/config/pitch402.config'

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
