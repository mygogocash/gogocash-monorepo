import type { Metadata } from 'next'
import { Anuphan, DM_Sans } from 'next/font/google'
import { cookies } from 'next/headers'
import React from 'react'

import { getLearnBrandShell } from '@/lib/learnBrand'
import { learnPublicOrigin } from '@/lib/learnContent'
import { resolveLearnTheme } from '@/lib/learnTheme'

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

export default async function PublicLearnLayout({ children }: { children: React.ReactNode }) {
  const shell = getLearnBrandShell()
  const cookieStore = await cookies()
  const cookieHeader = cookieStore
    .getAll()
    .map((entry) => `${entry.name}=${entry.value}`)
    .join('; ')
  const resolvedTheme = resolveLearnTheme(cookieHeader)

  return (
    <html data-theme={resolvedTheme} lang="en" style={{ colorScheme: resolvedTheme }}>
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
