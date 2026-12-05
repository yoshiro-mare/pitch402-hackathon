/**
 * Cycle, rollover, term and waitlist rules, run against the real store code.
 * No payment, no chain, no Spotify.
 *
 * v3 (pay for review): only a review still waiting for a decision carries into
 * the next cycle; accepted and declined reviews hold their slot for the cycle
 * they were bought in, then free it. v2 placements (paid terms) keep their old
 * rules, so the v2 rows below still exercise them.
 *
 *   npm run test:cycles                        # in-memory store
 *   npm run test:cycles -- --supabase          # Postgres (needs migration 004 and .env.local)
 *
 * In --supabase mode it creates one playlist named "unit-<random>" owned by
 * the demo curator and deletes it (with its rows) at the end.
 */
export {}

const useSupabase = process.argv.includes('--supabase')
if (!useSupabase) {
  process.env.SUPABASE_URL = ''
  process.env.SUPABASE_SERVICE_ROLE_KEY = ''
}
process.env.PITCH402_CYCLE_MINUTES = ''
process.env.PITCH402_WAITLIST_PRIORITY_MINUTES = ''

const config = await import('@/config/pitch402.config')
const store = await import('@/lib/store')
const cycle = await import('@/lib/cycle')
const { db } = await import('@/lib/db')

let failures = 0
function check(name: string, ok: boolean, detail: unknown = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`)
  if (!ok) failures += 1
}

const LEN = config.cycleLengthMs()
const id = `unit-${Math.random().toString(36).slice(2, 8)}`
console.log(`store: ${store.storageBackend()}  playlist: ${id}\n`)

try {
  // --- pure rules ---------------------------------------------------------------
  check('a cycle is 30 days', LEN === 30 * 86_400_000)
  check('terms cover 1, 3 and 12 cycles', cycle.termCycles('cycle') === 1 && cycle.termCycles('3m') === 3 && cycle.termCycles('1y') === 12)

  const base = { status: 'placed', holdsCycle: 1, lastCycle: 3 } as unknown as Parameters<typeof store.rollover>[0]
  check('rollover: a placement whose term covers the next cycle carries', store.rollover(base, 2) === 'carry')
  check('rollover: a placement past its last cycle completes', store.rollover({ ...base, lastCycle: 1 }, 2) === 'complete')
  check('rollover: a review in progress carries', store.rollover({ ...base, status: 'pending_review', lastCycle: null }, 2) === 'carry')
  check('rollover: a rejected review is left behind', store.rollover({ ...base, status: 'rejected' }, 2) === 'leave')
  check('rollover (v3): an accepted review frees its slot', store.rollover({ ...base, status: 'accepted', lastCycle: null }, 2) === 'leave')
  check('rollover (v3): a declined review frees its slot', store.rollover({ ...base, status: 'declined', lastCycle: null }, 2) === 'leave')
  check('rollover (v3): a cancelled review is left behind', store.rollover({ ...base, status: 'cancelled', lastCycle: null }, 2) === 'leave')

  // Kept check: was an accepted track still on the playlist KEPT_AFTER_DAYS later?
  const DAY = 86_400_000
  const placedAt = new Date(Date.now() - 20 * DAY).toISOString()
  const at = (days: number) => new Date(Date.parse(placedAt) + days * DAY).toISOString()
  const kept = (extra: Record<string, unknown>) =>
    cycle.keptStatus({ placement: { placedAt }, removedEarlyAt: null, termCheckedAt: null, termPresent: null, ...extra } as unknown as Parameters<typeof cycle.keptStatus>[0])
  check('kept: never written to Spotify is not_added', cycle.keptStatus({ placement: { placedAt: null } } as unknown as Parameters<typeof cycle.keptStatus>[0]) === 'not_added')
  check('kept: only checked before the mark is still watching', kept({ termCheckedAt: at(3), termPresent: true }) === 'watching')
  check('kept: seen at or after the mark is kept', kept({ termCheckedAt: at(config.KEPT_AFTER_DAYS), termPresent: true }) === 'kept')
  check('kept: gone before the mark is removed', kept({ removedEarlyAt: at(2), termCheckedAt: at(2), termPresent: false }) === 'removed')
  check('kept: gone only after the mark still counts as kept', kept({ removedEarlyAt: at(10), termCheckedAt: at(10), termPresent: false }) === 'kept')

  const accepted = (days: number) =>
    ({ status: 'accepted', placement: { status: 'placed', placedAt: new Date(Date.now() - days * DAY).toISOString() } }) as unknown as Parameters<typeof store.needsTermCheck>[0]
  check('the daily check watches an accepted track inside the watch window', store.needsTermCheck(accepted(5)))
  check('and stops watching it after KEEP_WATCH_DAYS', !store.needsTermCheck(accepted(config.KEEP_WATCH_DAYS + 1)))
  check('a declined review is never watched',
    !store.needsTermCheck({ status: 'declined', placement: { status: 'none', placedAt: null } } as unknown as Parameters<typeof store.needsTermCheck>[0]))

  // --- set up one cycle ----------------------------------------------------------
  await store.createPlaylist({ id, name: 'Unit test', curator: 'unit', curatorId: 'cur_demo', curatorWallet: '0x691870275DA1DE4236f6f5Ca03Bf9B44837917B5' })
  let p = (await store.getPlaylist(id))!
  check('a new playlist starts in cycle 1, open', p.cycle === 1 && p.status === 'open')
  const end1 = cycle.cycleEnd(p)
  check('cycle 1 ends 30 days after it started', Date.parse(end1) - Date.parse(p.cycleStartedAt) === LEN)

  const sell = (spot: number, term: 'cycle' | '3m' | '1y') =>
    store.sellSpot(p, {
      spot,
      amountAtomic: '1000000',
      amount: '1',
      term,
      trackUri: `spotify:track:${'x'.repeat(21)}${spot % 10}`,
      buyer: null,
      network: 'base-sepolia',
      paymentMethod: 'x402',
      paymentReference: null,
      payer: '0x0000000000000000000000000000000000000001',
      curatorWallet: p.curatorWallet,
      deadline: new Date(Date.now() + 72 * 3600_000).toISOString(),
      aiUsage: 'none',
    })

  const year = await sell(1, '1y')
  const quarter = await sell(2, '3m')
  const month = await sell(3, 'cycle')
  const pending = await sell(4, 'cycle')
  const rejected = await sell(5, 'cycle')
  const yes = await sell(6, 'cycle')
  const no = await sell(8, 'cycle')

  const placed = { status: 'placed' as const }
  await store.updateSubmission(id, year.id, { ...placed, lastCycle: 12 })
  await store.updateSubmission(id, quarter.id, { ...placed, lastCycle: 3 })
  await store.updateSubmission(id, month.id, { ...placed, lastCycle: 1 })
  await store.updateSubmission(id, rejected.id, { status: 'rejected' })
  const decidedAt = new Date().toISOString()
  await store.updateSubmission(id, yes.id, {
    status: 'accepted',
    decidedAt,
    feedback: { accepted: true, text: 'Great fit for the morning set.', fitRating: 5, hash: `0x${'1'.repeat(64)}` },
  })
  await store.updateSubmission(id, no.id, {
    status: 'declined',
    decidedAt,
    feedback: { accepted: false, text: 'w '.repeat(20).trim(), fitRating: 2, hash: `0x${'2'.repeat(64)}` },
  })
  for (const r of [year, quarter, month]) {
    await store.setPlacement(id, r.id, { status: 'placed', position: 0, snapshotId: 's', placedAt: new Date().toISOString(), error: null, reason: null })
  }

  p = (await store.getPlaylist(id))!
  check('cycle 1 holds six slots (the rejected one is free)', store.activeSold(p).length === 6 && !store.isTaken(p, 5))
  check('accepted and declined reviews hold their slot in the cycle they were bought', store.isTaken(p, 6) && store.isTaken(p, 8))
  const stored = (await store.getReceipt(no.id))!
  check('feedback is stored with its fit rating and hash', stored.feedback?.fitRating === 2 && stored.feedback?.hash === `0x${'2'.repeat(64)}`, stored.feedback)

  // --- the cycle ends ------------------------------------------------------------
  const start1 = Date.parse(p.cycleStartedAt)
  await store.updatePlaylist(id, { cycleStartedAt: new Date(Date.now() - 1.5 * LEN).toISOString() })
  const rewound1 = Date.now() - 1.5 * LEN
  p = (await store.getPlaylist(id))!
  check('reading the playlist after its end date moves it to cycle 2', p.cycle === 2, { cycle: p.cycle })
  check('cycle 2 starts exactly when cycle 1 ended', Math.abs(Date.parse(p.cycleStartedAt) - (rewound1 + LEN)) < 5_000)
  check('1y and 3m placements keep spots 1 and 2', store.isTaken(p, 1) && store.isTaken(p, 2))
  check('a review still in progress keeps spot 4', store.isTaken(p, 4))
  check('the 1-cycle placement frees spot 3', !store.isTaken(p, 3))
  check('v3 accepted and declined reviews free their slots', !store.isTaken(p, 6) && !store.isTaken(p, 8))
  const yesAfter = (await store.getReceipt(yes.id))!
  check('a decided review keeps its status after rollover', yesAfter.status === 'accepted' && (await store.getReceipt(no.id))!.status === 'declined', yesAfter.status)
  check('rolled-over submissions hold cycle 2 but were bought in cycle 1', p.sold.every((s) => s.holdsCycle === 2 && s.cycle === 1))
  const monthAfter = (await store.getReceipt(month.id))!
  check('the 1-cycle placement is completed', monthAfter.status === 'completed', monthAfter.status)
  check('price is never touched by rollover', (await store.getReceipt(year.id))!.amountAtomic === '1000000')
  void start1

  // A second buyer cannot take a rolled-over spot.
  let refused = false
  try {
    await sell(1, 'cycle')
  } catch (err) {
    refused = err instanceof store.SpotTakenError
  }
  check('a rolled-over spot cannot be sold again', refused)

  // --- several cycles at once ------------------------------------------------------
  await store.updatePlaylist(id, { cycleStartedAt: new Date(Date.now() - 3.2 * LEN).toISOString() })
  p = (await store.getPlaylist(id))!
  check('an idle playlist jumps straight to its current cycle (2 + 3 = 5)', p.cycle === 5, { cycle: p.cycle })
  check('the 3m placement (last cycle 3) completed on the way', (await store.getReceipt(quarter.id))!.status === 'completed')
  check('the 1y placement still holds spot 1 in cycle 5', store.isTaken(p, 1) && p.sold.find((s) => s.spot === 1)?.holdsCycle === 5)

  const term = cycle.serializeTerm((await store.getReceipt(year.id))!, p)
  check('the 1y term ends when cycle 12 ends', term.last_cycle === 12 && term.ends_at === cycle.cycleEnd(p, 12) && term.status === 'active', term)

  const work = await store.listTermWork()
  const workIds = new Set(work.map((r) => r.id))
  check('the term sweep sees the live placement and the finished ones still on Spotify',
    workIds.has(year.id) && workIds.has(quarter.id) && workIds.has(month.id) && !workIds.has(pending.id))

  // --- waitlist ------------------------------------------------------------------
  const wallet = '0x00000000000000000000000000000000000000aa'
  const join = (w: string, c = p.cycle + 1) =>
    store.joinWaitlist({ playlistId: id, cycle: c, wallet: w, trackUri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT', term: 'cycle', contact: null })
  const first = await join(wallet)
  const again = await join(wallet)
  check('joining the waitlist creates an entry', first.created && first.entry.status === 'waiting')
  check('joining twice returns the first entry', !again.created && again.entry.id === first.entry.id)
  check('one entry per wallet per cycle', (await store.listWaitlist(id, p.cycle + 1)).length === 1)

  // Priority applies to the cycle the entry waited for, in its first hours.
  await join(wallet, p.cycle)
  await store.updatePlaylist(id, { cycleStartedAt: new Date(Date.now() - 3600_000).toISOString() })
  p = (await store.getPlaylist(id))!
  let priority = await cycle.priorityFor(p)
  check('an hour into a cycle with a waitlist, the priority window is open', priority.active && priority.waiting.length === 1)
  check('the waitlisted wallet is recognised, whatever its letter case', cycle.priorityEntry(priority, wallet.toUpperCase().replace('0X', '0x')) !== null)
  check('any other wallet is not', cycle.priorityEntry(priority, '0x00000000000000000000000000000000000000bb') === null)
  const entry = cycle.priorityEntry(priority, wallet)!
  await store.setWaitlistClaim(entry.id, year.id)
  priority = await cycle.priorityFor(p)
  check('once everyone waitlisted has bought, the window closes early', !priority.active)
  await store.setWaitlistClaim(entry.id, null)
  check('a claim is given back when the purchase does not settle', (await cycle.priorityFor(p)).active)

  await store.updatePlaylist(id, { cycleStartedAt: new Date(Date.now() - 25 * 3600_000).toISOString() })
  p = (await store.getPlaylist(id))!
  check('after 24 hours the window closes for everyone', !(await cycle.priorityFor(p)).active)

  // --- the HTTP routes, on a full cycle (memory only: fills 100 spots) -------------
  if (!useSupabase) {
    const { NextRequest } = await import('next/server')
    const waitlistRoute = await import('@/app/api/v1/playlists/[id]/waitlist/route')
    const buyRoute = await import('@/app/api/v1/playlists/[id]/spots/[n]/route')
    const quoteRoute = await import('@/app/api/v1/playlists/[id]/quote/route')
    const full = `${id}-full`
    await store.createPlaylist({ id: full, name: 'Full', curator: 'unit', curatorId: 'cur_x', curatorWallet: '0x691870275DA1DE4236f6f5Ca03Bf9B44837917B5' })
    let fp = (await store.getPlaylist(full))!
    for (let spot = 1; spot <= 100; spot += 1) {
      await store.sellSpot(fp, {
        spot, amountAtomic: '1000000', amount: '1', term: spot === 7 ? '3m' : 'cycle', trackUri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
        buyer: null, network: 'base-sepolia', paymentMethod: 'x402', paymentReference: null, payer: null, curatorWallet: null, deadline: null,
        aiUsage: 'not_stated',
      })
    }
    for (const s of fp.sold) await store.updateSubmission(full, s.receiptId, { status: 'placed', lastCycle: s.term === '3m' ? 3 : 1 })
    fp = (await store.getPlaylist(full))!
    check('100 spots taken: the cycle is full', fp.status === 'full' && store.nextFreeSpot(fp) === null)

    const url = (path: string) => `http://localhost/api/v1/playlists/${full}${path}`
    const ctx = { params: Promise.resolve({ id: full }) }
    const call = async (fn: (req: InstanceType<typeof NextRequest>, c: typeof ctx) => Promise<Response>, path: string, body?: unknown, extra = {}) => {
      const res = await fn(new NextRequest(url(path), body === undefined ? {} : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), { ...ctx, ...extra } as typeof ctx)
      return { status: res.status, body: (await res.json()) as Record<string, any> }
    }

    const buy = await call((r) => buyRoute.POST(r, { params: Promise.resolve({ id: full, n: '50' }) }), '/spots/50', { track_uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT' })
    check('buying on a full cycle answers 409 cycle_full and points at the waitlist',
      buy.status === 409 && buy.body.error?.code === 'cycle_full' && String(buy.body.error?.next_action?.url).endsWith('/waitlist'), buy.body)
    const quote = await call(quoteRoute.GET, '/quote?next=1')
    const tier = await call(quoteRoute.GET, '/quote?tier=1')
    check('a tier quote is refused: one flat price per review', tier.status === 400 && tier.body.error?.code === 'tiers_removed', tier.body)
    check('quoting a full cycle offers the waitlist', quote.status === 409 && quote.body.reason === 'cycle_full' && quote.body.next_action?.method === 'POST', quote.body)

    const w = '0x00000000000000000000000000000000000000Cc'
    const joined = await call(waitlistRoute.POST, '/waitlist', { wallet: w, track_uri: 'https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT', contact: 'artist@example.com' })
    check('joining the waitlist is free and answers 201 with a place in line',
      joined.status === 201 && joined.body.position === 1 && joined.body.cycle === fp.cycle + 1 && joined.body.wallet === w.toLowerCase(), joined.body)
    const twice = await call(waitlistRoute.POST, '/waitlist', { wallet: w, track_uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT' })
    check('joining again answers 200 with the same entry', twice.status === 200 && twice.body.waitlist_id === joined.body.waitlist_id, twice.body)
    const oldTerm = await call(waitlistRoute.POST, '/waitlist', { wallet: w, track_uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT', term: '3m' })
    check('a 3m or 1y term is no longer offered', oldTerm.status === 400 && oldTerm.body.error?.code === 'term_not_offered', oldTerm.body)
    const bad = await call(waitlistRoute.POST, '/waitlist', { wallet: 'nope', track_uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT' })
    check('a bad wallet is refused', bad.status === 400 && bad.body.error?.code === 'invalid_wallet')
    const status = await call(waitlistRoute.GET, `/waitlist?wallet=${w}`)
    check('the wallet can see its place in line, and contact details stay private',
      status.body.wallet?.next_cycle?.position === 1 && !JSON.stringify(status.body).includes('artist@example.com'), status.body)

    // The cycle ends. Spot 7 (3m) rolls over; the waitlisted wallet gets the first 24 hours.
    await store.updatePlaylist(full, { cycleStartedAt: new Date(Date.now() - LEN - 3600_000).toISOString() })
    fp = (await store.getPlaylist(full))!
    check('in the next cycle only the 3m spot is still taken', fp.cycle === 2 && fp.status === 'open' && store.activeSold(fp).length === 1 && store.isTaken(fp, 7))
    const q2 = await call(quoteRoute.GET, '/quote?next=1')
    check('quotes say only waitlisted wallets can buy during the window',
      q2.body.buyable_by === 'waitlisted_wallets' && q2.body.cycle_info?.priority_window?.waitlisted_wallets === 1, q2.body.buyable_by)
    const mine = await call(waitlistRoute.GET, `/waitlist?wallet=${w}`)
    check('the waitlisted wallet is told it can buy now', mine.body.wallet?.this_cycle?.can_buy_now === true, mine.body.wallet)
  }

  // --- cycle changed under a purchase (Postgres only) -----------------------------
  if (useSupabase) {
    const stale = { ...p, sold: [...p.sold] }
    await store.updatePlaylist(id, { cycleStartedAt: new Date(Date.now() - 1.1 * LEN).toISOString() })
    p = (await store.getPlaylist(id))!
    let changed = false
    try {
      await store.sellSpot(stale, {
        spot: 50, amountAtomic: '1000000', amount: '1', term: 'cycle', trackUri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
        buyer: null, network: 'base-sepolia', paymentMethod: 'x402', paymentReference: null, payer: null, curatorWallet: null, deadline: null,
        aiUsage: 'not_stated',
      })
    } catch (err) {
      changed = err instanceof store.CycleChangedError
    }
    check('a sale into a cycle that already ended is refused by the database', changed)
  }
} finally {
  if (useSupabase) {
    await db().from('playlists').delete().eq('id', id)
  }
}

console.log(`\n${failures === 0 ? 'All checks passed.' : `${failures} check(s) failed.`}`)
process.exit(failures === 0 ? 0 : 1)
