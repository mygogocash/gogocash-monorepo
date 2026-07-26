import type { Metadata } from 'next'
import { Anuphan, DM_Sans } from 'next/font/google'
import React from 'react'

import { getLearnBrandShell } from '@/lib/learnBrand'
import { learnPublicOrigin } from '@/lib/learnContent'

import { CookiePreferences } from './components/CookiePreferences'
import { LearnFooter } from './components/LearnFooter'
import { LearnHeader } from './components/LearnHeader'
import './styles.css'

const dmSans = DM_Sans({
  display: 'swap',
  subsets: ['latin'],
  variable: '--font-dm-sans',
})
const anuphan = Anuphan({
  display: 'swap',
  subsets: ['latin', 'thai'],
  variable: '--font-anuphan',
})

export const metadata: Metadata = {
  metadataBase: new URL(learnPublicOrigin()),
  title: {
    default: 'GoGoCash Learn Center',
    template: '%s · GoGoCash Learn Center',
  },
  description:
    'Practical guides for earning cashback, tracking rewards, completing Quests, and getting more from GoGoCash.',
  icons: {
    icon: '/icon.svg',
  },
  openGraph: {
    siteName: 'GoGoCash Learn Center',
    type: 'website',
  },
}

export default function PublicLearnLayout({ children }: { children: React.ReactNode }) {
  const shell = getLearnBrandShell()

  return (
    <html lang="en">
      <body className={`${dmSans.variable} ${anuphan.variable}`}>
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        <LearnHeader shell={shell} />
        <main id="main-content">{children}</main>
        <LearnFooter shell={shell} />
        <CookiePreferences />
      </body>
    </html>
  )
}
