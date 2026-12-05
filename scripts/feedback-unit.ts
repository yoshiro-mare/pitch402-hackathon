/**
 * Decision rules and the onchain feedback hash (lib/feedback.ts). Pure: no
 * store, chain or Spotify.
 *
 *   npm run test:feedback
 */
export {}
const { parseDecision, feedbackHash, feedbackPreimage, wordCount, ratingMessage, similarity, findNearDuplicate, complaintMessage, isComplaintReason } = await import('@/lib/feedback')
const { keccak256, toBytes, recoverMessageAddress } = await import('viem')
const { privateKeyToAccount, generatePrivateKey } = await import('viem/accounts')

let failures = 0
function check(name: string, ok: boolean, detail: unknown = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  ${JSON.stringify(detail)}`}`)
  if (!ok) failures += 1
}

const twenty = 'The vocal sits behind the guitars and the hook arrives after a minute, which is late for this playlist and its morning audience.'
check('word count ignores punctuation-only tokens', wordCount('yes — this is   good !') === 4, wordCount('yes — this is   good !'))
check('a 20+ word decline with a fit rating is valid', 'decision' in parseDecision(false, { feedback: twenty, fit_rating: 2 }))

const short = parseDecision(false, { feedback: 'Not for us.', fit_rating: 2 })
check('a short decline is refused and says how many words it had', 'error' in short && /at least 20 words.*got 3/.test(short.error), short)
const noFit = parseDecision(false, { feedback: twenty })
check('a decline without a fit rating is refused', 'error' in noFit && /fit_rating/.test(noFit.error), noFit)
const badFit = parseDecision(false, { feedback: twenty, fit_rating: 7 })
check('a fit rating outside 1-5 is refused', 'error' in badFit, badFit)
const fracFit = parseDecision(false, { feedback: twenty, fit_rating: 2.5 })
check('a fractional fit rating is refused', 'error' in fracFit, fracFit)
check('the v2 "reason" field still works for a decline', 'decision' in parseDecision(false, { reason: twenty, fit_rating: 1 }))

check('an accept needs a short note', 'error' in parseDecision(true, { note: 'ok' }))
const yes = parseDecision(true, { note: 'Adding it to the morning set.' })
check('a 3+ word accept without a fit rating is valid', 'decision' in yes && yes.decision.fitRating === null, yes)
check('feedback over 2000 characters is refused', 'error' in parseDecision(false, { feedback: `${twenty} `.repeat(20), fit_rating: 2 }))

// The hash: anyone can rebuild it from the public fields.
const d = { accepted: false, text: twenty, fitRating: 2 }
const pre = feedbackPreimage('rcpt_abc', d)
check('the preimage is fixed-order JSON with v:3',
  pre === JSON.stringify({ v: 3, submission_id: 'rcpt_abc', accepted: false, fit_rating: 2, feedback: twenty }), pre)
check('feedback_hash = keccak256(utf8(preimage))', feedbackHash('rcpt_abc', d) === keccak256(toBytes(pre)))
check('editing one character changes the hash', feedbackHash('rcpt_abc', { ...d, text: `${twenty}!` }) !== feedbackHash('rcpt_abc', d))
check('the same feedback on another submission hashes differently', feedbackHash('rcpt_xyz', d) !== feedbackHash('rcpt_abc', d))
check('flipping accepted changes the hash', feedbackHash('rcpt_abc', { ...d, accepted: true }) !== feedbackHash('rcpt_abc', d))
check('non-ASCII feedback hashes as UTF-8', feedbackHash('r', { ...d, text: 'canción — très bien' }) === keccak256(toBytes(feedbackPreimage('r', { ...d, text: 'canción — très bien' }))))

// The rating message the paying wallet signs.
const account = privateKeyToAccount(generatePrivateKey())
const msg = ratingMessage('rcpt_abc', 4)
check('the rating message names the submission and the score', msg === 'Pitch402: I rate the feedback on submission rcpt_abc as 4 out of 5.', msg)
const sig = await account.signMessage({ message: msg })
check('a personal_sign of the message recovers the paying wallet', (await recoverMessageAddress({ message: msg, signature: sig })) === account.address)
check('the same signature does not verify a different score',
  (await recoverMessageAddress({ message: ratingMessage('rcpt_abc', 5), signature: sig })) !== account.address)

// Copy-paste guard.
const template = 'Thanks for sending this. The production is solid but the track does not fit the mood of this playlist right now, so I am passing. Keep going and send me your next release.'
check('identical text is similarity 1', similarity(template, template) === 1)
check('case and punctuation do not hide a copy', similarity(template, template.toUpperCase().replace(/[.,]/g, ' ')) === 1)
check('the template with the track name swapped in is a near-duplicate',
  findNearDuplicate(template.replace('this. The', 'Nightfall. The'), [{ id: 'a', text: template }])?.id === 'a')
check('genuinely different feedback is not a duplicate', findNearDuplicate(twenty + ' The mix is muddy in the low mids too.', [{ id: 'a', text: template }]) === null)
check('two different reviews of a similar track are not duplicates',
  findNearDuplicate('The drums are great but the vocal is buried under the synth pad and the chorus does not lift, so it would sit oddly between the tracks I already have here.',
    [{ id: 'a', text: 'The vocal is clear and the chorus lifts well, but the drums sound thin next to the other tracks and the intro runs too long for this playlist audience.' }]) === null)
check('short notes are never compared (saying "Love it, added" twice is fine)',
  findNearDuplicate('Love it, added today.', [{ id: 'a', text: 'Love it, added today.' }]) === null)
check('the closest earlier text is reported',
  findNearDuplicate(template, [{ id: 'far', text: twenty }, { id: 'near', text: template }])?.id === 'near')

// Complaints.
check('the complaint message names the submission and the reason',
  complaintMessage('rcpt_abc', 'copy_paste') === 'Pitch402: I report the review on submission rcpt_abc: copy_paste.')
check('the four reasons are accepted', ['copy_paste', 'did_not_listen', 'off_topic', 'abusive'].every(isComplaintReason))
check('"I disagree" is not a reason', !isComplaintReason('disagree') && !isComplaintReason(undefined))
const csig = await account.signMessage({ message: complaintMessage('rcpt_abc', 'copy_paste') })
check('a complaint signature does not verify another reason',
  (await recoverMessageAddress({ message: complaintMessage('rcpt_abc', 'abusive'), signature: csig })) !== account.address)
check('a rating signature cannot be replayed as a complaint',
  (await recoverMessageAddress({ message: complaintMessage('rcpt_abc', 'copy_paste'), signature: sig })) !== account.address)

console.log(`\n${failures === 0 ? 'All checks passed.' : `${failures} check(s) failed.`}`)
process.exit(failures === 0 ? 0 : 1)
