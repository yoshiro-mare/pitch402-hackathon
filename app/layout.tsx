import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import localFont from 'next/font/local'
import WalletPicker from './WalletPicker'

/**
 * The two faces the landing page was designed in, committed to app/fonts as
 * variable woff2 files (latin subset, from Fontsource; SIL OFL 1.1, licenses
 * alongside). Loaded with next/font/local, not next/font/google: the Google
 * loader downloads the files at build time, and a failed download broke a CI
 * build (run 47377456066). Now a build needs no network for fonts, and the
 * page still serves them from our own origin.
 */
const archivo = localFont({
  src: './fonts/archivo-latin-wght.woff2',
  weight: '100 900',
  style: 'normal',
  variable: '--font-sans',
  display: 'swap',
})

const mono = localFont({
  src: './fonts/jetbrains-mono-latin-wght.woff2',
  weight: '100 800',
  style: 'normal',
  variable: '--font-mono',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'Pitch402 — honest feedback from Spotify curators',
  description: 'Pay a Spotify curator for honest feedback on your track, by you or your AI agent. If they like it, they add it to their playlist. The payment buys the feedback, never the spot.',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${archivo.variable} ${mono.variable}`}>
      {/*
        No padding here. The landing runs full-bleed to the edge of the window
        and sets its own gutter; the demo console below it is padded by the
        section that wraps it.
      */}
      <body
        style={{
          margin: 0,
          padding: 0,
          background: '#0B0B0A',
          color: '#F1EFE9',
          fontFamily: 'var(--font-sans), Helvetica, sans-serif',
          WebkitFontSmoothing: 'antialiased',
          lineHeight: 1.5,
        }}
      >
        {children}
        {/* Opened by connect() when more than one browser wallet is installed. */}
        <WalletPicker />
      </body>
    </html>
  )
}
