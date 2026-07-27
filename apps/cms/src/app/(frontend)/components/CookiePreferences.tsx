'use client'

import { useEffect, useRef, useState } from 'react'

const STORAGE_KEY = 'gogocash_learn_cookie_preferences_v1'
const OPEN_EVENT = 'gogocash:open-cookie-preferences'
const CHANGE_EVENT = 'gogocash:cookie-preferences-changed'

type Preferences = {
  analytics: boolean
  version: 1
}

function savePreferences(preferences: Preferences) {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences))
  document.documentElement.dataset.analyticsConsent = preferences.analytics ? 'granted' : 'denied'
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: preferences }))
}

function openCookiePreferences() {
  window.dispatchEvent(new Event(OPEN_EVENT))
}

export function CookiePreferences() {
  const [open, setOpen] = useState(false)
  const [hasChoice, setHasChoice] = useState(true)
  const [analytics, setAnalytics] = useState(false)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const previousFocusRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const saved = window.localStorage.getItem(STORAGE_KEY)
    let active = true
    queueMicrotask(() => {
      if (!active) return
      if (!saved) setHasChoice(false)
      else {
        try {
          const parsed = JSON.parse(saved) as Preferences
          setAnalytics(parsed.analytics === true)
          document.documentElement.dataset.analyticsConsent =
            parsed.analytics === true ? 'granted' : 'denied'
        } catch {
          setHasChoice(false)
        }
      }
    })
    const show = () => setOpen(true)
    window.addEventListener(OPEN_EVENT, show)
    return () => {
      active = false
      window.removeEventListener(OPEN_EVENT, show)
    }
  }, [])

  useEffect(() => {
    if (!open) return

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null
    const frame = window.requestAnimationFrame(() => closeButtonRef.current?.focus())

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        return
      }
      if (event.key !== 'Tab') return

      const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
      )
      if (!focusable?.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      window.cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKeyDown)
      previousFocusRef.current?.focus()
    }
  }, [open])

  function commit(nextAnalytics: boolean) {
    setAnalytics(nextAnalytics)
    setHasChoice(true)
    setOpen(false)
    savePreferences({ analytics: nextAnalytics, version: 1 })
  }

  return (
    <>
      {!hasChoice ? (
        <aside className="cookie-banner" aria-label="Cookie notice">
          <div>
            <strong>We use cookies to improve the Learn Center.</strong>
            <p>
              Essential cookies keep the site working. Optional analytics help us improve our
              guides.
            </p>
          </div>
          <div className="cookie-actions">
            <button
              className="button button--secondary"
              onClick={() => setOpen(true)}
              type="button"
            >
              Cookie settings
            </button>
            <button className="button button--primary" onClick={() => commit(true)} type="button">
              Accept all cookies
            </button>
          </div>
        </aside>
      ) : null}

      {open ? (
        <div className="dialog-backdrop" role="presentation">
          <section
            aria-labelledby="cookie-settings-title"
            aria-modal="true"
            className="preference-dialog"
            id="cookie-settings"
            ref={dialogRef}
            role="dialog"
          >
            <div className="dialog-heading">
              <div>
                <p className="eyebrow">Privacy choices</p>
                <h2 id="cookie-settings-title">Cookie settings</h2>
              </div>
              <button
                aria-label="Close cookie settings"
                onClick={() => setOpen(false)}
                ref={closeButtonRef}
                type="button"
              >
                ×
              </button>
            </div>
            <div className="preference-row">
              <div>
                <strong>Essential cookies</strong>
                <p>
                  Required for secure sign-in, language choices, color theme preference
                  (gogocash_theme), and core site features.
                </p>
              </div>
              <span>Always on</span>
            </div>
            <label className="preference-row">
              <span>
                <strong>Analytics cookies</strong>
                <small>Help GoGoCash understand which guides are useful.</small>
              </span>
              <input
                checked={analytics}
                onChange={(event) => setAnalytics(event.target.checked)}
                type="checkbox"
              />
            </label>
            <div className="dialog-actions">
              <button
                className="button button--secondary"
                onClick={() => commit(false)}
                type="button"
              >
                Reject optional
              </button>
              <button
                className="button button--primary"
                onClick={() => commit(analytics)}
                type="button"
              >
                Save preferences
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </>
  )
}

export function CookieSettingsButton() {
  return (
    <button className="footer-link-button" onClick={openCookiePreferences} type="button">
      Cookie Settings
    </button>
  )
}
