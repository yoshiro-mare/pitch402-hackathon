/**
 * Smoke test of the public, agent-facing API. Spends nothing and needs no
 * secrets: it reads the discovery documents, quotes, and asks for a spot
 * without paying, then checks the x402 challenge matches the quote.
 *
 *   node scripts/api-smoke.mjs [--base http://localhost:3000]
 *
 * CI runs it against a production build with the in-memory store.
 */
const i = process.argv.indexOf('--base')
const base = (i >= 0 ? process.argv[i + 1] : 'http://localhost:3000').replace(/\/$/, '')
const TRACK = 'spotify:track:4cOdK2wGLETKBW3PvgPWqT'

let failures = 0
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

async function get(path) {
  const res = await fetch(`${base}${path}`)
  const text = await res.text()
  let body = null
  try {
    body = JSON.parse(text)
  } catch {}
  return { status: res.status, body, text, headers: res.headers }
}

async function buy(spot, query = '', body = { track_uri: TRACK }) {
  const res = await fetch(`${base}/api/v1/playlists/demo/spots/${spot}${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers }
}

// --- discovery ---------------------------------------------------------------
const agent = await get('/.well-known/agent.json')
check('agent.json is served', agent.status === 200 && Array.isArray(agent.body?.endpoints), String(agent.status))
check('agent.json describes curator auth', agent.body?.curator_auth?.scheme === 'Bearer')
const llms = await get('/llms.txt')
check('llms.txt is served', llms.status === 200 && llms.text.includes('/api/v1/playlists'))
check('llms.txt says onchain, never on-chain', !/on-chain/i.test(llms.text))
const skill = await get('/skill.md')
check('skill.md is served', skill.status === 200 && skill.text.includes('Never assume a price'))
for (const page of ['/', '/agents', '/curator']) {
  check(`page ${page} renders`, (await get(page)).status === 200)
}

// --- playlists and quotes ------------------------------------------------------
const list = await get('/api/v1/playlists')
check('playlists list includes demo', list.status === 200 && list.body?.playlists?.some((p) => p.id === 'demo'))
const demo = await get('/api/v1/playlists/demo')
check('playlist detail has 100 review slots and one flat price', demo.body?.spots_per_cycle === 100 && Number(demo.body?.pricing?.review_price) > 0 && demo.body?.pricing?.tiers === undefined, JSON.stringify(demo.body?.pricing))
check('playlist detail shows genres, AI policy and vetting', Array.isArray(demo.body?.genres) && typeof demo.body?.ai_policy?.policy === 'string' && typeof demo.body?.vetting?.min_followers === 'number')
check('missing playlist is 404', (await get('/api/v1/playlists/nope-nope')).status === 404)

const reviewPrice = demo.body?.pricing?.review_price
const q1 = await get('/api/v1/playlists/demo/quote?spot=1')
const q50 = await get('/api/v1/playlists/demo/quote?spot=50')
check('the price never depends on the slot', q1.body?.price?.amount === reviewPrice && q50.body?.price?.amount === reviewPrice, JSON.stringify([q1.body?.price, q50.body?.price]))
check('a quote says it buys one review', q50.body?.price?.what === 'one review', JSON.stringify(q50.body?.price))
check('a quote says the curator is paid either way', q50.body?.review?.model === 'pay_for_review', JSON.stringify(q50.body?.review).slice(0, 200))
const next = await get('/api/v1/playlists/demo/quote?next=1')
check('next=1 returns a free slot', Number.isInteger(next.body?.spot))
check('slot 0 is refused', (await get('/api/v1/playlists/demo/quote?spot=0')).status === 400)
check('slot 101 is refused', (await get('/api/v1/playlists/demo/quote?spot=101')).status === 400)
const q3m = await get('/api/v1/playlists/demo/quote?spot=5&term=3m')
check('3m and 1y terms are no longer sold', q3m.status === 400 && q3m.body?.error?.code === 'term_not_offered', JSON.stringify(q3m.body).slice(0, 200))
const qTier = await get('/api/v1/playlists/demo/quote?tier=top')
check('tier quotes are refused', qTier.status === 400 && qTier.body?.error?.code === 'tiers_removed', JSON.stringify(qTier.body).slice(0, 200))

// --- the x402 challenge --------------------------------------------------------
const challenge = await buy(50)
check('unpaid buy answers 402', challenge.status === 402, String(challenge.status))
const header = challenge.headers.get('payment-required')
let required = null
try {
  required = JSON.parse(Buffer.from(header ?? '', 'base64').toString())
} catch {}
const accept = required?.accepts?.[0]
check('402 carries a payment-required header', !!accept, header ?? 'none')
check('x402 amount equals the quote (atomic)', accept?.amount === q50.body?.price?.amount_atomic, `${accept?.amount} vs ${q50.body?.price?.amount_atomic}`)
check('x402 network is Base Sepolia', accept?.network === 'eip155:84532', accept?.network)
check('x402 asset is Base Sepolia USDC', accept?.asset?.toLowerCase() === '0x036cbd53842c5426634e7929541ec2318f3dcf7e', accept?.asset)

check('malformed track is refused before payment', (await buy(51, '', { track_uri: 'not a track' })).status === 400)
check('an unknown ai_usage is refused before payment', (await buy(53, '', { track_uri: TRACK, ai_usage: 'robots' })).status === 400)
const hsk = await buy(52, '?network=hsk-testnet')
check('HashKey testnet is advertised but not settled', hsk.status === 402 && hsk.body?.error === 'settlement_unavailable_on_network', JSON.stringify(hsk.body).slice(0, 200))

// --- cycles and the waitlist (step 4) ----------------------------------------------
const info = demo.body?.cycle_info
check('playlist reports when its cycle ends', info && Date.parse(info.ends_at) > Date.parse(info.started_at), JSON.stringify(info))
check('cycles are 30 days', info?.length_days === 30, String(info?.length_days))
check('quote says who can buy', q50.body?.buyable_by === 'anyone', q50.body?.buyable_by)

async function post(path, body) {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json().catch(() => ({})) }
}
const wallet = '0x00000000000000000000000000000000000000aa'
const early = await post('/api/v1/playlists/demo/waitlist', { wallet, track_uri: TRACK })
check('the waitlist is closed while slots are free', early.status === 409 && early.body?.error?.code === 'cycle_open', JSON.stringify(early.body).slice(0, 200))
const wl = await get(`/api/v1/playlists/demo/waitlist?wallet=${wallet}`)
check('waitlist status is public', wl.status === 200 && wl.body?.next_cycle?.cycle === demo.body?.cycle + 1, JSON.stringify(wl.body).slice(0, 200))
check('waitlist never serves contact details', !JSON.stringify(wl.body).includes('contact'))
check('waitlist refuses a bad wallet', (await get('/api/v1/playlists/demo/waitlist?wallet=nope')).status === 400)

// --- curator trust (step 5) ---------------------------------------------------------
const trust = demo.body?.curator_trust
check('playlist detail carries a curator record', ['unclaimed', 'new', 'established'].includes(trust?.label), JSON.stringify(trust))
check('a record never shows a rate before enough decisions', trust?.label === 'established' || !trust?.acceptance_rate)
check('the record never mentions streams', !/stream/i.test(JSON.stringify(trust ?? {})))
check('unknown curator profile is 404', (await get('/api/v1/curators/cur_nope')).status === 404)

// --- review endpoints ------------------------------------------------------------
check('unknown submission is 404', (await get('/api/v1/submissions/rcpt_nope')).status === 404)
for (const action of ['accept', 'reject', 'cancel']) {
  const r = await fetch(`${base}/api/v1/submissions/rcpt_nope/${action}`, { method: 'POST' })
  check(`${action} without a curator token is 401`, r.status === 401, String(r.status))
}
const rate = await post('/api/v1/submissions/rcpt_nope/rate', { usefulness: 4, signature: '0x00' })
check('rating an unknown submission is 404', rate.status === 404, String(rate.status))

// --- CORS for browser agents -------------------------------------------------------
const pre = await fetch(`${base}/api/v1/curator/me`, { method: 'OPTIONS' })
check('CORS preflight allows bearer auth', (pre.headers.get('access-control-allow-headers') ?? '').includes('authorization'))
check('CORS exposes the x402 headers', (challenge.headers.get('access-control-expose-headers') ?? '').includes('payment-required'))

console.log(failures ? `\n${failures} FAILED` : '\nall passed')
process.exit(failures ? 1 : 0)
