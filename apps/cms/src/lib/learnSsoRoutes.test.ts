import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GET as callback } from '../app/(frontend)/auth/learn/callback/route'
import { POST as logout } from '../app/(frontend)/auth/learn/logout/route'
import { GET as session } from '../app/(frontend)/auth/learn/session/route'

const LEARN_ORIGIN = 'https://learn-preview.gogocash.co'
const SESSION_COOKIE = '__Host-gogocash_learn_session'

function request(path: string, init: ConstructorParameters<typeof NextRequest>[1] = {}) {
  return new NextRequest(`${LEARN_ORIGIN}${path}`, init)
}

describe('Learn SSO route security', () => {
  beforeEach(() => {
    process.env.GOGOCASH_ENV = 'preview'
    process.env.PAYLOAD_PUBLIC_SERVER_URL = LEARN_ORIGIN
    process.env.GOGOCASH_CUSTOMER_ORIGIN = 'https://preview.gogocash.co'
    process.env.GOGOCASH_API_URL = 'https://api-preview.gogocash.co'
    process.env.LEARN_SSO_SERVER_SECRET = 's'.repeat(32)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.GOGOCASH_ENV
    delete process.env.PAYLOAD_PUBLIC_SERVER_URL
    delete process.env.GOGOCASH_CUSTOMER_ORIGIN
    delete process.env.GOGOCASH_API_URL
    delete process.env.LEARN_SSO_SERVER_SECRET
  })

  it('requires the exact Learn Origin on logout POST', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const response = await logout(
      request('/auth/learn/logout', {
        headers: { cookie: `${SESSION_COOKIE}=${'t'.repeat(43)}` },
        method: 'POST',
      }),
    )
    expect(response.status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('preserves the cookie and returns 503 when revoke is unavailable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 429 })))
    const response = await logout(
      request('/auth/learn/logout', {
        headers: {
          cookie: `${SESSION_COOKIE}=${'t'.repeat(43)}`,
          origin: LEARN_ORIGIN,
        },
        method: 'POST',
      }),
    )

    expect(response.status).toBe(503)
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('returns a state-bound customer handoff only after successful revoke', async () => {
    const state = 'l'.repeat(43)
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          logoutState: state,
          returnTo: `${LEARN_ORIGIN}/?loggedOut=1`,
        }),
      ),
    )
    const response = await logout(
      request('/auth/learn/logout', {
        headers: {
          cookie: `${SESSION_COOKIE}=${'t'.repeat(43)}`,
          origin: LEARN_ORIGIN,
        },
        method: 'POST',
      }),
    )
    const payload = (await response.json()) as { logoutUrl: string }
    const handoff = new URL(payload.logoutUrl)

    expect(response.status).toBe(200)
    expect(handoff.origin).toBe('https://preview.gogocash.co')
    expect(handoff.searchParams.get('state')).toBe(state)
    expect(handoff.searchParams.get('returnTo')).toBe(`${LEARN_ORIGIN}/?loggedOut=1`)
    expect(response.headers.get('set-cookie')).toContain(SESSION_COOKIE)
  })

  it('preserves a session on profile 429 but deletes it on 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 429 })))
    const throttled = await session(
      request('/auth/learn/session', {
        headers: { cookie: `${SESSION_COOKIE}=${'t'.repeat(43)}` },
      }),
    )
    expect(throttled.status).toBe(503)
    expect(throttled.headers.get('set-cookie')).toBeNull()

    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 })))
    const unauthorized = await session(
      request('/auth/learn/session', {
        headers: { cookie: `${SESSION_COOKIE}=${'t'.repeat(43)}` },
      }),
    )
    expect(unauthorized.status).toBe(200)
    expect(unauthorized.headers.get('set-cookie')).toContain(SESSION_COOKIE)
  })

  it('sets no-referrer, no-store, and Pragma on callback failures', async () => {
    const response = await callback(request('/auth/learn/callback?state=attacker-state'))
    expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('pragma')).toBe('no-cache')
  })

  it('starts a new one-time sign-in request when code exchange is interrupted', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })))
    const state = 'state-value'
    const response = await callback(
      request(`/auth/learn/callback?state=${state}&code=single-use-code`, {
        headers: {
          cookie: [
            `gogocash_learn_sso_state=${state}`,
            'gogocash_learn_sso_verifier=verifier-value',
            'gogocash_learn_sso_return=%2Fguide',
          ].join('; '),
        },
      }),
    )
    const body = await response.text()

    expect(response.status).toBe(503)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(body).toContain('Try signing in again')
    expect(body).toContain('/auth/learn/start?returnTo=%2Fguide')
    expect(body).not.toContain('Refresh')
  })
})
