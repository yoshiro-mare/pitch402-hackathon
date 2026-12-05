/**
 * Exercises the curator API end to end with throwaway wallets: wallet sign-in,
 * ownership checks, pricing edits reaching public quotes, agent key limits,
 * and sign-out. Spends nothing; no transaction is sent.
 *
 *   node scripts/curator-flow.mjs [--base http://localhost:3000]
 *
 * Creates one playlist named "flow-<random>" and two throwaway curator accounts.
 * Safe on any environment.
 *
 * Cleanup: when SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are set (run with
 * --env-file=.env.local against the deployment that uses that database), the
 * script deletes exactly what it created, even if a check failed:
 *   - its flow-<random> playlist, only if no submission was ever made on it
 *     (deleting a playlist cascades to its submissions, which are curator
 *     records linked onchain, so a playlist with any is left alone);
 *   - the two curator accounts it signed in, only if they own no playlist and
 *     no submission pays to their wallet. Their tokens go with them.
 * Without those variables (CI, the in-memory store) there is nothing to clean:
 * the server forgets everything on restart. --keep skips cleanup.
 */
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { createSiweMessage } from 'viem/siwe'

const i = process.argv.indexOf('--base')
const base = (i >= 0 ? process.argv[i + 1] : 'http://localhost:3000').replace(/\/$/, '')

let failures = 0
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${detail}`}`)
  if (!ok) failures += 1
}

async function call(method, path, { token, body } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: await res.json().catch(() => ({})) }
}

async function signIn(account, tweak = (m) => m) {
  const { body: n } = await call('GET', '/api/v1/curator/auth/nonce')
  const message = createSiweMessage(tweak({ ...n.message, address: account.address, issuedAt: new Date() }))
  const signature = await account.signMessage({ message })
  return { ...(await call('POST', '/api/v1/curator/auth/verify', { body: { message, signature } })), message, signature }
}

const alice = privateKeyToAccount(generatePrivateKey())
const mallory = privateKeyToAccount(generatePrivateKey())
const id = `flow-${Math.random().toString(36).slice(2, 8)}`

try {

  // --- sign-in ---------------------------------------------------------------
  const a = await signIn(alice)
  check('wallet sign-in returns a session', a.status === 200 && a.body.token?.startsWith('p402_s_'), JSON.stringify(a.body))
  const session = a.body.token

  const replay = await call('POST', '/api/v1/curator/auth/verify', { body: { message: a.message, signature: a.signature } })
  check('the same signed message cannot be used twice', replay.status === 401 && replay.body.error?.code === 'invalid_nonce', JSON.stringify(replay.body))

  const wrongDomain = await signIn(alice, (m) => ({ ...m, domain: 'evil.example' }))
  check('a message for another domain is refused', wrongDomain.status === 400 && wrongDomain.body.error?.code === 'wrong_domain')

  const { body: n2 } = await call('GET', '/api/v1/curator/auth/nonce')
  const forged = createSiweMessage({ ...n2.message, address: alice.address, issuedAt: new Date() })
  const forgedSig = await mallory.signMessage({ message: forged })
  const f = await call('POST', '/api/v1/curator/auth/verify', { body: { message: forged, signature: forgedSig } })
  check("signing for someone else's address is refused", f.status === 401 && f.body.error?.code === 'invalid_signature', JSON.stringify(f.body))

  check('no token: 401', (await call('GET', '/api/v1/curator/me')).status === 401)
  check('garbage token: 401', (await call('GET', '/api/v1/curator/me', { token: 'p402_s_nope' })).status === 401)

  const me = await call('GET', '/api/v1/curator/me', { token: session })
  check('me returns the signed-in wallet', me.body.curator?.wallet === alice.address, JSON.stringify(me.body))

  // --- playlists and pricing -------------------------------------------------
  const created = await call('POST', '/api/v1/curator/playlists', { token: session, body: { id, name: 'Flow Test' } })
  check('create playlist', created.status === 201 && created.body.payout_wallet === alice.address, JSON.stringify(created.body))
  // --- public record (step 5) ----------------------------------------------------
  const curatorId = me.body.curator?.id
  check('/curator/me shows the curator their public record', me.body.public_trust?.label === 'new' && me.body.public_trust?.counts?.decided === 0, JSON.stringify(me.body.public_trust))
  const profile = await call('GET', `/api/v1/curators/${curatorId}`)
  check('public profile by id: new curator, raw counts, no rates', profile.status === 200 && profile.body.label === 'new' && profile.body.acceptance_rate === null && profile.body.counts?.reviews === 0, JSON.stringify(profile.body).slice(0, 200))
  check('public profile lists the new playlist', profile.body.playlists?.some((p) => p.id === id))
  check('public profile explains how to verify onchain', profile.body.verify?.events?.opened?.startsWith('ReviewOpened') && profile.body.verify?.contracts?.length >= 1)
  const byWallet = await call('GET', `/api/v1/curators/${alice.address}`)
  check('public profile by wallet is the same curator', byWallet.status === 200 && byWallet.body.curator?.id === curatorId)
  check('unknown curator is 404', (await call('GET', '/api/v1/curators/cur_nope')).status === 404)
  const pub = await call('GET', `/api/v1/playlists/${id}`)
  check('playlist detail carries the curator record', pub.body.curator_trust?.curator_id === curatorId && pub.body.curator_trust?.label === 'new')
  const quoted = await call('GET', `/api/v1/playlists/${id}/quote?next=1`)
  check('quotes carry the curator record, right before paying', quoted.body.curator_trust?.profile_url?.endsWith(`/api/v1/curators/${curatorId}`))

  check('duplicate id refused', (await call('POST', '/api/v1/curator/playlists', { token: session, body: { id, name: 'x' } })).status === 409)
  check('bad id refused', (await call('POST', '/api/v1/curator/playlists', { token: session, body: { id: 'Bad Id!', name: 'x' } })).status === 400)

  const demoBefore = await call('GET', '/api/v1/playlists/demo/quote?next=1')
  const priced = await call('PATCH', `/api/v1/curator/playlists/${id}`, {
    token: session,
    body: { review_price: '3.5', genres: ['Indie Pop', ' lo-fi ', 'indie pop'], ai_policy: 'no_generated' },
  })
  check('edit review price, genres and AI policy', priced.status === 200, JSON.stringify(priced.body))
  const q1 = await call('GET', `/api/v1/playlists/${id}/quote?spot=1`)
  const q2 = await call('GET', `/api/v1/playlists/${id}/quote?spot=50`)
  check('public quote uses the new flat price on every slot', q1.body.price?.amount === '3.5' && q2.body.price?.amount === '3.5', JSON.stringify([q1.body.price, q2.body.price]))
  const pubAfter = await call('GET', `/api/v1/playlists/${id}`)
  check('genres are cleaned: lowercase, trimmed, deduplicated', JSON.stringify(pubAfter.body.genres) === JSON.stringify(['indie pop', 'lo-fi']), JSON.stringify(pubAfter.body.genres))
  check('the AI policy is public', pubAfter.body.ai_policy?.policy === 'no_generated', JSON.stringify(pubAfter.body.ai_policy))
  const filtered = await call('GET', '/api/v1/playlists?genre=pop')
  check('the genre filter finds it by substring', filtered.body.playlists?.some((p) => p.id === id))
  const noAi = await call('GET', '/api/v1/playlists?ai_usage=generated')
  check('the ai_usage filter hides playlists that refuse generated tracks', !noAi.body.playlists?.some((p) => p.id === id))
  const refusedBuy = await call('POST', `/api/v1/playlists/${id}/spots/1`, { body: { track_uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT', ai_usage: 'generated' } })
  check('a generated track is refused before payment', refusedBuy.status === 400 && refusedBuy.body.error?.code === 'ai_policy_mismatch', JSON.stringify(refusedBuy.body).slice(0, 200))
  const unstated = await call('POST', `/api/v1/playlists/${id}/spots/1`, { body: { track_uri: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT' } })
  check('this policy needs ai_usage stated', unstated.status === 400 && unstated.body.error?.code === 'ai_usage_required', JSON.stringify(unstated.body).slice(0, 200))
  const demo = await call('GET', '/api/v1/playlists/demo/quote?next=1')
  check('other playlists keep their own prices', demo.body.price?.amount === demoBefore.body.price?.amount, JSON.stringify(demo.body.price))

  for (const [label, body] of [
    ['negative price', { review_price: '-1' }],
    ['zero price', { review_price: '0' }],
    ['price over the cap', { review_price: '1000000' }],
    ['the old tiers', { tiers: { top: '5' } }],
    ['the old term multipliers', { term_multipliers: { '1y': 8 } }],
    ['an unknown AI policy', { ai_policy: 'maybe' }],
    ['too many genres', { genres: ['a', 'b', 'c', 'd', 'e', 'f'] }],
  ]) {
    const r = await call('PATCH', `/api/v1/curator/playlists/${id}`, { token: session, body })
    check(`refuses ${label}`, r.status === 400, JSON.stringify(r.body))
  }

  // --- another curator cannot touch it ---------------------------------------
  const m = await signIn(mallory)
  const ms = m.body.token
  check('another curator cannot edit the playlist', (await call('PATCH', `/api/v1/curator/playlists/${id}`, { token: ms, body: { name: 'mine' } })).status === 403)
  check('another curator cannot start Spotify connect', (await call('GET', `/api/v1/curator/spotify/connect?playlist=${id}`, { token: ms })).status === 403)
  check('Spotify connect without auth is refused', (await call('GET', `/api/v1/curator/spotify/connect?playlist=${id}`)).status === 401)
  const mq = await call('GET', '/api/v1/curator/submissions', { token: ms })
  check("another curator's queue is empty", mq.status === 200 && mq.body.count === 0)

  // --- agent keys --------------------------------------------------------------
  const k = await call('POST', '/api/v1/curator/keys', { token: session, body: { label: 'test agent' } })
  check('mint an agent key', k.status === 201 && k.body.key?.startsWith('p402_k_'), JSON.stringify(k.body))
  const agent = k.body.key
  check('agent key reads the queue', (await call('GET', '/api/v1/curator/submissions', { token: agent })).status === 200)
  check('agent key edits prices', (await call('PATCH', `/api/v1/curator/playlists/${id}`, { token: agent, body: { review_price: '4' } })).status === 200)
  check('agent key cannot move payouts', (await call('PATCH', `/api/v1/curator/playlists/${id}`, { token: agent, body: { payout_wallet: mallory.address } })).status === 403)
  check('agent key cannot mint keys', (await call('POST', '/api/v1/curator/keys', { token: agent })).status === 403)
  check('another curator cannot revoke it', (await call('DELETE', `/api/v1/curator/keys/${k.body.id}`, { token: ms })).status === 404)
  check('revoke the agent key', (await call('DELETE', `/api/v1/curator/keys/${k.body.id}`, { token: session })).status === 200)
  check('revoked key stops working', (await call('GET', '/api/v1/curator/me', { token: agent })).status === 401)

  // --- sign-out ------------------------------------------------------------------
  check('sign out', (await call('DELETE', '/api/v1/curator/auth/session', { token: session })).status === 200)
  check('signed-out session stops working', (await call('GET', '/api/v1/curator/me', { token: session })).status === 401)
} finally {
  if (!process.argv.includes('--keep')) await cleanup()
}

/** Delete what this run created, through the database, with every guard checked first. */
async function cleanup() {
  const url = process.env.SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.log('\ncleanup: skipped (no SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY; an in-memory server needs none)')
    return
  }
  const rest = async (path, method = 'GET') => {
    const res = await fetch(`${url}/rest/v1/${path}`, {
      method,
      headers: { apikey: key, authorization: `Bearer ${key}`, prefer: 'return=representation' },
    })
    if (!res.ok) throw new Error(`${method} ${path.split('?')[0]} -> ${res.status} ${(await res.text()).slice(0, 200)}`)
    return res.json()
  }
  try {
    const [playlist] = await rest(`playlists?id=eq.${id}&select=id`)
    if (!playlist) {
      console.log(`\ncleanup: ${id} is not in this database (the server under test uses another store); nothing deleted`)
      return
    }
    const sold = await rest(`spots?playlist_id=eq.${id}&select=id&limit=1`)
    if (sold.length) {
      console.log(`\ncleanup: ${id} has submissions, so it is kept as a curator record`)
    } else {
      await rest(`playlists?id=eq.${id}`, 'DELETE')
      console.log(`\ncleanup: deleted playlist ${id}`)
    }
    for (const account of [alice, mallory]) {
      const wallet = account.address.toLowerCase()
      const [curator] = await rest(`curators?wallet=eq.${wallet}&select=id`)
      if (!curator) continue
      const owns = await rest(`playlists?curator_id=eq.${curator.id}&select=id&limit=1`)
      const paid = await rest(`spots?curator_wallet=ilike.${wallet}&select=id&limit=1`)
      if (owns.length || paid.length) {
        console.log(`cleanup: kept curator ${curator.id} (it owns a playlist or a submission)`)
        continue
      }
      await rest(`curators?id=eq.${curator.id}`, 'DELETE')
      console.log(`cleanup: deleted curator ${curator.id}`)
    }
  } catch (err) {
    // A failed cleanup must not hide the test result; say what is left behind.
    console.log(`\ncleanup failed, ${id} and its curators may be left behind: ${err.message}`)
  }
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed')
process.exit(failures ? 1 : 0)
