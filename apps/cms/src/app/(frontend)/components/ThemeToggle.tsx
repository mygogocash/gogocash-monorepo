'use client'

import {
  buildThemePreferenceCookie,
  parseThemePreference,
  resolveTheme,
  THEME_PREFERENCE_COOKIE_NAME,
  type ThemePreference,
} from '@gogocash/brand-shell'
import { useEffect, useState } from 'react'

const PREFERENCES: readonly ThemePreference[] = ['system', 'light', 'dark']

function readCookiePreference(): ThemePreference {
  if (typeof document === 'undefined') return 'system'
  const match = document.cookie
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${THEME_PREFERENCE_COOKIE_NAME}=`))
  return parseThemePreference(match?.slice(THEME_PREFERENCE_COOKIE_NAME.length + 1))
}

function applyResolved(preference: ThemePreference) {
  const systemDark = window.matchMedia('(prefers-color-scheme: dark)').matches
  const resolved = resolveTheme(preference, systemDark ? 'dark' : 'light')
  document.documentElement.dataset.theme = resolved
  document.documentElement.style.colorScheme = resolved
}

export function ThemeToggle() {
  const [preference, setPreference] = useState<ThemePreference>('system')

  useEffect(() => {
    const saved = readCookiePreference()
    queueMicrotask(() => {
      setPreference(saved)
      applyResolved(saved)
    })

    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => {
      if (readCookiePreference() === 'system') applyResolved('system')
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  function select(next: ThemePreference) {
    setPreference(next)
    document.cookie = buildThemePreferenceCookie(next, {
      hostname: window.location.hostname,
      secure: window.location.protocol === 'https:',
    })
    applyResolved(next)
  }

  return (
    <div className="theme-toggle" role="group" aria-label="Color theme">
      {PREFERENCES.map((option) => (
        <button
          aria-pressed={preference === option}
          className={preference === option ? 'is-active' : undefined}
          key={option}
          onClick={() => select(option)}
          type="button"
        >
          {option === 'system' ? 'System' : option === 'light' ? 'Light' : 'Dark'}
        </button>
      ))}
    </div>
  )
}
