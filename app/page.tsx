/**
 * One URL, two halves. The landing explains pay-for-review; the console below
 * it is the working demo that takes a real payment for one review.
 */

import Landing from './Landing'
import Demo from './Demo'
import { LINE } from './theme'

export default function Home() {
  return (
    <>
      <Landing />

      {/*
        One palette throughout. The rule is the only seam: above it you are
        being sold to, below it you are holding the API.
      */}
      <section id="console" style={{ borderTop: `1px solid ${LINE}` }}>
        <Demo />
      </section>
    </>
  )
}
