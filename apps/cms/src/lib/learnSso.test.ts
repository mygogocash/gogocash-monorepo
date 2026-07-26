import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  fetchLearnProfile,
  learnApiOrigin,
  learnServerSecret,
  learnSsoCookies,
  learnSsoOrigin,
  normalizeLearnReturnTo,
  pkceChallenge,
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
    process.env.GOGOCASH_CUSTOMER_ORIGIN = 'https://gogocash.co'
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

  it('preserves the session on rate limits and server errors, but expires it on auth failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 429 })))
    await expect(fetchLearnProfile('token')).rejects.toMatchObject({
      status: 429,
    })

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })))
    await expect(fetchLearnProfile('token')).resolves.toBeNull()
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
