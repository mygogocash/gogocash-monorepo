import type { Metadata } from 'next'
import Link from 'next/link'
import React from 'react'

import { learnPublicOrigin } from '@/lib/learnContent'

import './styles.css'

export const metadata: Metadata = {
  metadataBase: new URL(learnPublicOrigin()),
  title: {
    default: 'GoGoCash Learn',
    template: '%s · GoGoCash Learn',
  },
  description:
    'Practical guides for earning cashback, tracking rewards, completing Quests, and getting more from GoGoCash.',
  icons: {
    icon: '/icon.svg',
  },
  openGraph: {
    siteName: 'GoGoCash Learn',
    type: 'website',
  },
}

export default function PublicLearnLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        <header className="site-header">
          <div className="site-shell site-header__inner">
            <Link className="brand" href="/" aria-label="GoGoCash Learn home">
              <span className="brand__mark" aria-hidden="true">
                GC
              </span>
              <span className="brand__name">
                GoGoCash <strong>Learn</strong>
              </span>
            </Link>
            <nav className="site-nav" aria-label="Primary navigation">
              <Link href="/">Guides</Link>
              <a className="site-nav__cta" href="https://gogocash.co">
                Start earning
              </a>
            </nav>
          </div>
        </header>
        <main id="main-content">{children}</main>
        <footer className="site-footer">
          <div className="site-shell site-footer__inner">
            <div>
              <strong>GoGoCash Learn</strong>
              <p>Clear answers for smarter cashback shopping.</p>
            </div>
            <div className="site-footer__links">
              <a href="https://gogocash.co/privacy-policy">Privacy Policy</a>
              <a href="https://gogocash.co/term-of-use">Terms of Use</a>
              <a href="https://gogocash.co/terms-of-service">Terms of Service</a>
            </div>
          </div>
        </footer>
      </body>
    </html>
  )
}
