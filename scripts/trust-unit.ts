/**
 * Trust-signal math (lib/trust.ts computeTrust). Pure: no store, chain or Spotify.
 *
 *   npm run test:trust
 */
export {}
process.env.SUPABASE_URL = ''
process.env.SUPABASE_SERVICE_ROLE_KEY = ''

const { computeTrust, complaintStats } = await import('@/lib/trust')
const { computeStats } = await import('@/lib/stats')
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

// Complaints and suspension.
const DAY_MS = 86_400_000
const nowC = Date.parse('2026-12-20T00:00:00Z')
const complained = (status: 'open' | 'upheld' | 'dismissed', resolvedDaysAgo: number | null) =>
  ({ ...v3('declined'), complaint: { reason: 'copy_paste', details: null, filedAt: new Date(nowC - 10 * DAY_MS).toISOString(), signature: '0x', status,
    resolvedAt: resolvedDaysAgo === null ? null : new Date(nowC - resolvedDaysAgo * DAY_MS).toISOString(), resolutionNote: null, refundTx: null } }) as unknown as Receipt
const two = complaintStats([complained('upheld', 5), complained('upheld', 30), complained('dismissed', 3), complained('open', null), v3('accepted')], nowC)
check('complaints: filed, upheld, dismissed and open are counted', two.filed === 4 && two.upheld === 2 && two.dismissed === 1 && two.open === 1, two)
check('complaints: 2 upheld in 90 days does not suspend', !two.suspended && two.upheld_last_90_days === 2, two)
const three = complaintStats([complained('upheld', 5), complained('upheld', 30), complained('upheld', 89)], nowC)
check('complaints: 3 upheld in 90 days suspends', three.suspended && three.suspend_at === 3, three)
const aged = complaintStats([complained('upheld', 5), complained('upheld', 30), complained('upheld', 120)], nowC)
check('complaints: an upheld complaint older than 90 days stops counting toward suspension', !aged.suspended && aged.upheld === 3 && aged.upheld_last_90_days === 2, aged)
check('complaints: open and dismissed never suspend', !complaintStats([complained('open', null), complained('dismissed', 1), complained('dismissed', 2), complained('dismissed', 3)], nowC).suspended)
check('complaints are part of the curator record', computeTrust([complained('upheld', 5)], nowC).complaints.upheld === 1)

// Platform stats (lib/stats.ts): v3 only.
const statRows = [
  ...v3rows.map((r) => (r.status === 'expired' ? ({ ...r, addedAt: '2026-12-06T10:00:00Z' } as Receipt) : r)),
  { ...sub('placed', 1), addedAt: '2026-12-04T10:00:00Z' } as Receipt,
  { ...sub('expired', 72), addedAt: '2026-12-04T10:00:00Z' } as Receipt,
  { ...v3('declined'), complaint: { status: 'upheld', resolvedAt: new Date(nowC).toISOString() } } as unknown as Receipt,
]
const st = computeStats(statRows, nowC)
check('stats: v2 placements and v2 expiries are left out', st.reviews.decided === 11 && st.reviews.accepted === 6 && st.reviews.declined === 5 && st.reviews.expired === 1, st.reviews)
check('stats: curators get 90% of decided reviews (11 USDC gross → 9.9)', st.usdc.paid_to_curators === '9.9' && st.usdc.platform_fees === '1.1', st.usdc)
check('stats: refunds = escrow refunds + upheld complaints (2 + 1)', st.usdc.refunded_to_artists === '3' && st.usdc.refunded_for_complaints === '1', st.usdc)
check('stats: complaints counted', st.complaints.filed === 1 && st.complaints.upheld === 1, st.complaints)

console.log(`\n${failures === 0 ? 'All checks passed.' : `${failures} check(s) failed.`}`)
process.exit(failures === 0 ? 0 : 1)
