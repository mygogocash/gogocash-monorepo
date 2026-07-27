'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'

import type { LearnBrandShell } from '@/lib/learnBrand'
import type { LearnSessionProfile } from '@/lib/learnSso'

type SessionState =
  | { status: 'loading' }
  | { status: 'guest' }
  | { status: 'authenticated'; profile: LearnSessionProfile }

const navIconPaths: Record<string, string> = {
  digital: 'M5 16.5h13a4 4 0 0 0 .3-8 6.5 6.5 0 0 0-12.4 1.4A3.4 3.4 0 0 0 5 16.5Z',
  electronics: 'M7 3.5h10v17H7z M10 17.5h4',
  fashion: 'M8 5.5 4 8l2.5 4L9 10v10h6V10l2.5 2L20 8l-4-2.5L14 3h-4Z',
  fire: 'M12 21c4 0 7-2.7 7-6.7 0-3.2-1.7-5.7-5.2-8.6.1 2.4-.8 4-2 4.8.2-3-1.7-5.6-4.3-7.5.2 3.4-2.5 5.2-2.5 8.8C5 18.2 8 21 12 21Z',
  health: 'M12 20S4 15.6 4 9.8C4 5.7 9.1 4.2 12 7.5 14.9 4.2 20 5.7 20 9.8 20 15.6 12 20 12 20Z',
  shop: 'M4 9h16l-1.4-5H5.4L4 9Zm2 0v11h12V9M9 20v-6h6v6',
  travel: 'm3 13 18-8-7 16-2-6-6-2Z M12 15 8 9',
}

function LineIcon({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg aria-hidden="true" fill="none" height={size} viewBox="0 0 24 24" width={size}>
      <path
        d={navIconPaths[name] || navIconPaths.shop}
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.7"
      />
    </svg>
  )
}

function SearchIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="20" viewBox="0 0 24 24" width="20">
      <circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" strokeWidth="1.8" />
      <path d="m15.5 15.5 5 5" stroke="currentColor" strokeLinecap="round" strokeWidth="1.8" />
    </svg>
  )
}

function GlobeIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="20" viewBox="0 0 24 24" width="20">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="1.7" />
      <path
        d="M3 12h18M12 3c2.5 2.8 3.8 5.8 3.8 9S14.5 18.2 12 21c-2.5-2.8-3.8-5.8-3.8-9S9.5 5.8 12 3Z"
        stroke="currentColor"
        strokeWidth="1.7"
      />
    </svg>
  )
}

function currentReturnTo() {
  return `${window.location.pathname}${window.location.search}${window.location.hash}`
}

export function LearnHeader({ shell }: { shell: LearnBrandShell }) {
  const [session, setSession] = useState<SessionState>({ status: 'loading' })
  const [language, setLanguage] = useState<string>(shell.localeRegion.defaultLanguage)
  const [region, setRegion] = useState<string>(shell.localeRegion.defaultRegion)
  const [signInHref, setSignInHref] = useState('/auth/learn/start?prompt=login&returnTo=%2F')
  const [logoutState, setLogoutState] = useState<'idle' | 'loading' | 'error'>('idle')

  useEffect(() => {
    const savedLanguage = window.localStorage.getItem('gogocash_learn_language')
    const savedRegion = window.localStorage.getItem('gogocash_learn_region')
    const explicitSignIn = new URL('/auth/learn/start', window.location.origin)
    explicitSignIn.searchParams.set('prompt', 'login')
    explicitSignIn.searchParams.set('returnTo', currentReturnTo())

    let active = true
    queueMicrotask(() => {
      if (!active) return
      if (savedLanguage) setLanguage(savedLanguage)
      if (savedRegion) setRegion(savedRegion)
      setSignInHref(explicitSignIn.toString())
    })
    void fetch('/auth/learn/session', {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    })
      .then(async (response) => {
        const payload = (await response.json()) as
          LearnSessionProfile | { authenticated: false; checked?: boolean }
        if (!active) return
        if (payload.authenticated === true) {
          setSession({ profile: payload, status: 'authenticated' })
          return
        }
        setSession({ status: 'guest' })
        if (!payload.checked) {
          const start = new URL('/auth/learn/start', window.location.origin)
          start.searchParams.set('returnTo', currentReturnTo())
          window.location.replace(start)
        }
      })
      .catch(() => {
        if (active) setSession({ status: 'guest' })
      })

    return () => {
      active = false
    }
  }, [])

  function updatePreference(kind: 'language' | 'region', value: string) {
    window.localStorage.setItem(`gogocash_learn_${kind}`, value)
    if (kind === 'language') {
      setLanguage(value)
      document.documentElement.setAttribute('lang', value)
      window.dispatchEvent(new CustomEvent('gogocash:learn-language-changed', { detail: value }))
    } else {
      setRegion(value)
    }
  }

  async function signOut() {
    setLogoutState('loading')
    try {
      const response = await fetch('/auth/learn/logout', {
        headers: { Accept: 'application/json' },
        method: 'POST',
      })
      const payload = (await response.json().catch(() => null)) as { logoutUrl?: string } | null
      if (response.ok && payload?.logoutUrl) {
        window.location.assign(payload.logoutUrl)
        return
      }
    } catch {
      // Preserve the current Learn session when revocation cannot be confirmed.
    }
    setLogoutState('error')
  }

  return (
    <header className="learn-header">
      <div className="desktop-header">
        <div className="header-shell header-main">
          <a className="brand-link" href={shell.destinations.home} aria-label="GoGoCash home">
            <img alt="" height="56" src={shell.assets.logoMark.sourceHints.web} width="56" />
            <span>GoGoCash</span>
          </a>

          <form action={shell.destinations.search} className="customer-search" role="search">
            <SearchIcon />
            <input
              aria-label="Search brands, stores, products, or cashback"
              name="q"
              placeholder="Search brands, stores, products, or cashback"
              type="search"
            />
            <kbd>⌘K</kbd>
          </form>

          <div className="header-actions">
            <a
              className={
                shell.assets.questHeader.sourceHints.web
                  ? 'quest-pill quest-pill--asset'
                  : 'quest-pill'
              }
              href={shell.destinations.quest}
            >
              {shell.assets.questHeader.sourceHints.web ? (
                <img
                  alt={shell.assets.questHeader.alt}
                  height="44"
                  src={shell.assets.questHeader.sourceHints.web}
                  width="169"
                />
              ) : (
                <span>Quest</span>
              )}
            </a>
            {session.status === 'authenticated' ? (
              <details className="profile-menu">
                <summary>
                  {session.profile.user.avatarUrl ? (
                    <img alt="" src={session.profile.user.avatarUrl} />
                  ) : (
                    <span className="profile-avatar" aria-hidden="true">
                      {session.profile.user.displayName.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <span className="profile-summary-copy">
                    <strong>{session.profile.user.displayName}</strong>
                    <small>
                      {new Intl.NumberFormat(language === 'th' ? 'th-TH' : 'en-GB', {
                        currency: session.profile.user.wallet.currency,
                        style: 'currency',
                      }).format(Number(session.profile.user.wallet.amount) || 0)}
                    </small>
                  </span>
                </summary>
                <div className="header-popover profile-popover">
                  <a href={shell.destinations.profile}>Profile</a>
                  <a href={shell.destinations.wallet}>Wallet</a>
                  <button
                    disabled={logoutState === 'loading'}
                    onClick={() => void signOut()}
                    type="button"
                  >
                    {logoutState === 'loading' ? 'Signing out…' : 'Sign out'}
                  </button>
                  {logoutState === 'error' ? (
                    <small className="logout-error" role="alert">
                      We could not sign you out. Please try again.
                    </small>
                  ) : null}
                </div>
              </details>
            ) : (
              <a className="sign-in-button" href={signInHref}>
                {session.status === 'loading' ? 'Checking…' : 'Sign in'}
              </a>
            )}
            <details className="locale-menu">
              <summary aria-label={shell.localeRegion.ariaLabel}>
                <GlobeIcon />
              </summary>
              <div className="header-popover locale-popover">
                <strong>{shell.localeRegion.sections.language}</strong>
                {shell.localeRegion.languages.map((option) => (
                  <button
                    aria-pressed={language === option.code}
                    key={option.code}
                    onClick={() => updatePreference('language', option.code)}
                    type="button"
                  >
                    <span>{option.flag}</span> {option.label}
                  </button>
                ))}
                <strong>{shell.localeRegion.sections.region}</strong>
                <select
                  aria-label="Region"
                  onChange={(event) => updatePreference('region', event.target.value)}
                  value={region}
                >
                  {shell.localeRegion.regions.map((option) => (
                    <option key={option.code} value={option.code}>
                      {option.flag} {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </details>
          </div>
        </div>
        <nav className="category-bar" aria-label="GoGoCash categories">
          <div className="header-shell category-bar__inner">
            {shell.headerNavItems.map((item) => (
              <a
                className={item.active ? 'is-active' : undefined}
                href={item.href}
                key={item.id}
              >
                <LineIcon name={item.icon} />
                {item.label}
              </a>
            ))}
          </div>
        </nav>
      </div>

      <div className="mobile-header">
        <Link className="brand-link" href="/" aria-label="GoGoCash Learn Center home">
          <img alt="" height="42" src={shell.assets.logoMark.sourceHints.web} width="42" />
          <span>
            GoGoCash <strong>Learn Center</strong>
          </span>
        </Link>
        <div className="mobile-header__actions">
          <Link className="icon-button" href="/#learn-search" aria-label="Search Learn Center">
            <SearchIcon />
          </Link>
          <details className="mobile-menu">
            <summary className="icon-button" aria-label="Open menu">
              ☰
            </summary>
            <nav className="mobile-menu__panel" aria-label="Learn Center menu">
              <Link href="/">Learn Center home</Link>
              <a href={shell.destinations.home}>GoGoCash home</a>
              <a href={shell.destinations.brands}>Explore brands</a>
              <a href={shell.destinations.quest}>Quest</a>
              {session.status === 'authenticated' ? (
                <>
                  <a href={shell.destinations.profile}>Profile</a>
                  <button
                    disabled={logoutState === 'loading'}
                    onClick={() => void signOut()}
                    type="button"
                  >
                    {logoutState === 'loading' ? 'Signing out…' : 'Sign out'}
                  </button>
                  {logoutState === 'error' ? (
                    <small className="logout-error" role="alert">
                      We could not sign you out. Please try again.
                    </small>
                  ) : null}
                </>
              ) : (
                <a href={signInHref}>Sign in</a>
              )}
            </nav>
          </details>
        </div>
      </div>
    </header>
  )
}
