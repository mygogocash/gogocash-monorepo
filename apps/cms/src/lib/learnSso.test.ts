import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  fetchLearnProfile,
  learnApiOrigin,
  learnServerSecret,
  learnSsoCookies,
  learnSsoOrigin,
  normalizeLearnReturnTo,
  pkceChallenge,
  privateCookie,
  safeEquals,
  learnSsoHandoffUrl,
} from './learnSso'

describe('Learn SSO helpers', () => {
  const prior = {
    api: process.env.GOGOCASH_API_URL,
    customer: process.env.GOGOCASH_CUSTOMER_ORIGIN,
    environment: process.env.GOGOCASH_ENV,
    learn: process.env.PAYLOAD_PUBLIC_SERVER_URL,
    secret: process.env.LEARN_SSO_SERVER_SECRET,
  }

  beforeEach(() => {
    process.env.GOGOCASH_ENV = 'production'
    process.env.PAYLOAD_PUBLIC_SERVER_URL = 'https://learn.gogocash.co'
    process.env.GOGOCASH_CUSTOMER_ORIGIN = 'https://app.gogocash.co'
    process.env.GOGOCASH_API_URL = 'https://api.gogocash.co'
    process.env.LEARN_SSO_SERVER_SECRET = 's'.repeat(32)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    process.env.GOGOCASH_ENV = prior.environment
    process.env.PAYLOAD_PUBLIC_SERVER_URL = prior.learn
    process.env.GOGOCASH_CUSTOMER_ORIGIN = prior.customer
    process.env.GOGOCASH_API_URL = prior.api
    process.env.LEARN_SSO_SERVER_SECRET = prior.secret
  })

  it('normalizes same-origin relative return paths', () => {
    expect(normalizeLearnReturnTo('/cashback-guide?q=tracking#setup')).toBe(
      '/cashback-guide?q=tracking#setup',
    )
    expect(normalizeLearnReturnTo('https://attacker.example/steal')).toBe('/')
    expect(normalizeLearnReturnTo('//attacker.example/steal')).toBe('/')
  })

  it('creates an RFC 7636 S256 challenge', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    )
  })

  it('compares state without accepting different lengths', () => {
    expect(safeEquals('same-state', 'same-state')).toBe(true)
    expect(safeEquals('same-state', 'different-state')).toBe(false)
    expect(safeEquals('short', 'longer-state')).toBe(false)
  })

  it('adds explicit login prompting only when requested', () => {
    const explicit = new URL(
      learnSsoHandoffUrl({
        codeChallenge: 'challenge',
        prompt: 'login',
        state: 'state-value',
      }),
    )
    expect(explicit.pathname).toBe('/learn-sso')
    expect(explicit.origin).toBe('https://app.gogocash.co')
    expect(explicit.searchParams.get('prompt')).toBe('login')
    expect(explicit.searchParams.get('redirectUri')).toBe(
      'https://learn.gogocash.co/auth/learn/callback',
    )

    const automatic = new URL(
      learnSsoHandoffUrl({ codeChallenge: 'challenge', state: 'state-value' }),
    )
    expect(automatic.searchParams.has('prompt')).toBe(false)
  })

  it('fails closed on non-canonical hosted origins and weak server credentials', () => {
    process.env.GOGOCASH_ENV = 'preview'
    process.env.PAYLOAD_PUBLIC_SERVER_URL = 'https://learn-preview.gogocash.co'
    process.env.GOGOCASH_CUSTOMER_ORIGIN = 'https://preview.gogocash.co'
    process.env.GOGOCASH_API_URL = 'https://api-preview.gogocash.co'
    expect(learnSsoOrigin()).toBe('https://learn-preview.gogocash.co')
    expect(learnApiOrigin()).toBe('https://api-preview.gogocash.co')

    process.env.GOGOCASH_API_URL = 'http://api-preview.gogocash.co'
    expect(() => learnApiOrigin()).toThrow('canonical hosted origin')
    process.env.GOGOCASH_API_URL = 'https://api-preview.gogocash.co'
    process.env.LEARN_SSO_SERVER_SECRET = 'short'
    expect(() => learnServerSecret()).toThrow('at least 32 characters')
  })

  it('uses a __Host- session cookie in hosted environments', () => {
    expect(learnSsoCookies.session).toBe('__Host-gogocash_learn_session')
  })

  // The state and verifier cookies carry the CSRF and PKCE binding. Without the
  // __Host- prefix any sibling *.gogocash.co origin can plant them with
  // Domain=gogocash.co and defeat the callback's binding checks.
  it('host-locks every SSO handshake cookie in hosted environments', () => {
    expect(learnSsoCookies.state).toBe('__Host-gogocash_learn_sso_state')
    expect(learnSsoCookies.verifier).toBe('__Host-gogocash_learn_sso_verifier')
    expect(learnSsoCookies.returnTo).toBe('__Host-gogocash_learn_sso_return')
    expect(learnSsoCookies.checked).toBe('__Host-gogocash_learn_sso_checked')
  })

  it('drops the __Host- prefix locally, where cookies cannot be Secure', () => {
    process.env.GOGOCASH_ENV = 'local'
    process.env.PAYLOAD_PUBLIC_SERVER_URL = 'http://localhost:3002'
    process.env.GOGOCASH_CUSTOMER_ORIGIN = 'http://localhost:8081'
    process.env.GOGOCASH_API_URL = 'http://localhost:8080'

    expect(learnSsoCookies.session).toBe('gogocash_learn_session')
    expect(learnSsoCookies.state).toBe('gogocash_learn_sso_state')
    expect(learnSsoCookies.verifier).toBe('gogocash_learn_sso_verifier')
  })

  // A __Host- cookie is rejected by the browser unless it is Secure and
  // Path=/, so these flags are load-bearing, not cosmetic. httpOnly keeps the
  // session token out of document.cookie under the shipped 'unsafe-inline' CSP.
  it('marks private cookies httpOnly, Secure, SameSite=lax and Path=/', () => {
    const cookie = privateCookie(600)

    expect(cookie.httpOnly).toBe(true)
    expect(cookie.secure).toBe(true)
    expect(cookie.sameSite).toBe('lax')
    expect(cookie.path).toBe('/')
    expect(cookie.maxAge).toBe(600)
  })

  it('still marks cookies httpOnly and SameSite=lax when running locally', () => {
    process.env.GOGOCASH_ENV = 'local'
    process.env.PAYLOAD_PUBLIC_SERVER_URL = 'http://localhost:3002'
    process.env.GOGOCASH_CUSTOMER_ORIGIN = 'http://localhost:8081'
    process.env.GOGOCASH_API_URL = 'http://localhost:8080'
    const cookie = privateCookie(600)

    expect(cookie.httpOnly).toBe(true)
    expect(cookie.sameSite).toBe('lax')
    expect(cookie.secure).toBe(false)
  })

  it('preserves the session on rate limits and server errors, but expires it on auth failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 429 })))
    await expect(fetchLearnProfile('token')).rejects.toMatchObject({
      status: 429,
    })

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })))
    await expect(fetchLearnProfile('token')).resolves.toBeNull()
  })

  // 401 means the member's session is gone; 403 means OUR server credential was
  // rejected. Collapsing them made a mid-rotation secret mismatch look like mass
  // session expiry, deleting every signed-in reader's cookie.
  it('treats a rejected server credential as an outage, not as an expired session', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 403 })))
    await expect(fetchLearnProfile('token')).rejects.toMatchObject({ status: 403 })
  })

  it('sends the server credential on profile reads', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        authenticated: true,
        user: {
          id: 'user-id',
          displayName: 'Nina',
          avatarUrl: null,
          membershipTier: null,
          wallet: { amount: '1.00', currency: 'THB' },
        },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await fetchLearnProfile('opaque-token')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.gogocash.co/auth/learn-session/profile',
      expect.objectContaining({
        headers: expect.objectContaining({
          'X-Learn-Server-Secret': 's'.repeat(32),
        }),
      }),
    )
  })
})
