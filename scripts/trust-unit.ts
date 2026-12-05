/**
 * Trust-signal math (lib/trust.ts computeTrust). Pure: no store, chain or Spotify.
 *
 *   npm run test:trust
 */
export {}
process.env.SUPABASE_URL = ''
process.env.SUPABASE_SERVICE_ROLE_KEY = ''

const { computeTrust } = await import('@/lib/trust')
type Receipt = Parameters<typeof computeTrust>[0][number]

let failures = 0
function check(name: string, ok: boolean, detail: unknown = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${JSON.stringify(detail)}`}`)
  if (!ok) failures += 1
}

const t0 = Date.parse('2026-12-01T00:00:00Z')
let n = 0
function sub(status: Receipt['status'], hours: number | null, amount = '1000000', settled = true): Receipt {
  n += 1
  return {
    id: `rcpt_${n}`,
    status,
    settled,
    amountAtomic: amount,
    addedAt: new Date(t0).toISOString(),
    decidedAt: hours === null ? null : new Date(t0 + hours * 3_600_000).toISOString(),
    curatorWallet: '0xabc',
  } as unknown as Receipt
}

// A new curator: 1 of 1 must never read as 100%.
const fresh = computeTrust([sub('placed', 2)])
check('one accepted review: label is new', fresh.label === 'new', fresh.label)
check('new curators get counts but no rate', fresh.counts.accepted === 1 && fresh.acceptance_rate === null)
check('new curators get no median or expiry share', fresh.response.median_hours === null && fresh.response.expired_share === null)

// An established curator: 7 accepted (placed/completed), 3 rejected, 2 expired, 1 in progress.
const rows = [
  ...[1, 2, 3, 4, 5].map((h) => sub('placed', h)),
  sub('completed', 6),
  sub('completed', 7),
  sub('rejected', 10),
  sub('rejected', 20),
  sub('rejected', 30),
  sub('expired', 72),
  sub('expired', 72),
  sub('pending_review', null, '3000000'),
  sub('legacy', 1, '9000000'),
  sub('placed', 1, '5000000', false),
]
const t = computeTrust(rows)
check('10 decided reviews: established', t.label === 'established' && t.counts.decided === 10, t.counts)
check('legacy and unsettled rows are not counted', t.counts.reviews === 13, t.counts.reviews)
check('acceptance = accepted / decided (7/10)', t.acceptance_rate === 0.7, t.acceptance_rate)
check('expiries are not decisions and not rejections', t.counts.rejected === 3 && t.counts.expired_without_decision === 2)
check('median response over the curator’s own decisions (1..7,10,20,30 h → 5.5)', t.response.median_hours === 5.5, t.response)
check('expired share = expired / (decided + expired) = 2/12', t.response.expired_share === 0.167, t.response.expired_share)
check('money: reviewed 15, released 7, refunded 5, held 3 USDC',
  t.money.reviewed === '15' && t.money.released === '7' && t.money.refunded === '5' && t.money.held_in_escrow === '3', t.money)
check('refund count is rejections plus expiries', t.money.refunds === 5)
check('released + refunded + held = reviewed', 7 + 5 + 3 === Number(t.money.reviewed))
check('an empty record is new with zero counts', computeTrust([]).label === 'new' && computeTrust([]).counts.reviews === 0)

// --- v3: paid for a decision, either way ---------------------------------------
const DAY = 86_400_000
const now = Date.now()
function v3(status: Receipt['status'], extra: Record<string, unknown> = {}): Receipt {
  return { ...sub(status, 4), artistRating: null, placement: { status: 'none', placedAt: null }, removedEarlyAt: null, termCheckedAt: null, termPresent: null, ...extra } as unknown as Receipt
}
const placedAt = new Date(now - 20 * DAY).toISOString()
const checkedAt = new Date(now - 1 * DAY).toISOString()
const keptRow = (present: boolean, removedDaysAfter: number | null = null) =>
  v3('accepted', {
    placement: { status: 'placed', placedAt },
    termCheckedAt: removedDaysAfter === null ? checkedAt : new Date(Date.parse(placedAt) + removedDaysAfter * DAY).toISOString(),
    termPresent: present,
    removedEarlyAt: removedDaysAfter === null ? null : new Date(Date.parse(placedAt) + removedDaysAfter * DAY).toISOString(),
  })
const v3rows = [
  keptRow(true), keptRow(true), keptRow(true), keptRow(true), keptRow(false, 2),
  v3('accepted', { placement: { status: 'placed', placedAt: new Date(now - 2 * DAY).toISOString() }, termCheckedAt: checkedAt, termPresent: true }),
  ...[1, 2, 3, 4].map(() => v3('declined')),
  v3('cancelled'),
  v3('expired'),
].map((r, i) => ({ ...r, artistRating: i < 5 ? [5, 4, 4, 3, 4][i] : null }) as Receipt)
const v = computeTrust(v3rows)
check('v3: accepted + declined are decisions (6 + 4 = 10)', v.counts.decided === 10 && v.counts.accepted === 6 && v.counts.rejected === 4, v.counts)
check('v3: a declined review pays the curator, like an accepted one', v.money.paid_to_curator === '10', v.money)
check('v3: cancelled and expired reviews refund in full', v.money.refunded === '2' && v.counts.cancelled_by_curator === 1, v.money)
check('v3: a cancel is not counted as a decision or an expiry', v.counts.expired_without_decision === 1)
check('v3: feedback average appears at 5 ratings (5,4,4,3,4 → 4)', v.feedback.rated === 5 && v.feedback.average_usefulness === 4, v.feedback)
check('v3: kept share over finished watches (4 kept, 1 removed → 0.8)', v.kept.kept === 4 && v.kept.removed_within_days === 1 && v.kept.kept_share === 0.8, v.kept)
check('v3: a track added 2 days ago is still being watched', v.kept.still_watching === 1, v.kept)
const few = computeTrust(v3rows.slice(0, 3))
check('v3: under 5 ratings, no feedback average', few.feedback.average_usefulness === null && few.feedback.rated === 3, few.feedback)
check('v3: under 5 finished watches, no kept share', few.kept.kept_share === null, few.kept)

console.log(`\n${failures === 0 ? 'All checks passed.' : `${failures} check(s) failed.`}`)
process.exit(failures === 0 ? 0 : 1)
