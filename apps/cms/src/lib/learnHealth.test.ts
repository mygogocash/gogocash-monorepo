import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GET as health } from '../app/health/route'

describe('Learn CMS readiness', () => {
  const prior = {
    api: process.env.GOGOCASH_API_URL,
    customer: process.env.GOGOCASH_CUSTOMER_ORIGIN,
    environment: process.env.GOGOCASH_ENV,
    learn: process.env.PAYLOAD_PUBLIC_SERVER_URL,
    secret: process.env.LEARN_SSO_SERVER_SECRET,
  }

  beforeEach(() => {
    process.env.GOGOCASH_ENV = 'preview'
    process.env.PAYLOAD_PUBLIC_SERVER_URL = 'https://learn-preview.gogocash.co'
    process.env.GOGOCASH_CUSTOMER_ORIGIN = 'https://preview.gogocash.co'
    process.env.GOGOCASH_API_URL = 'https://api-preview.gogocash.co'
    process.env.LEARN_SSO_SERVER_SECRET = 's'.repeat(32)
  })

  afterEach(() => {
    vi.restoreAllMocks()
    process.env.GOGOCASH_ENV = prior.environment
    process.env.PAYLOAD_PUBLIC_SERVER_URL = prior.learn
    process.env.GOGOCASH_CUSTOMER_ORIGIN = prior.customer
    process.env.GOGOCASH_API_URL = prior.api
    process.env.LEARN_SSO_SERVER_SECRET = prior.secret
  })

  it('reports ready when the complete hosted SSO configuration is valid', async () => {
    const response = health()

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      ok: true,
      service: '@gogocash/cms',
      learnSso: 'ready',
    })
  })

  // Railway gates the deploy on this path. The Learn content site serves fine
  // without SSO, so a missing SSO variable must not fail the container
  // healthcheck and roll back the whole site — it is reported, not fatal.
  it('stays healthy but reports the SSO fault when configuration is incomplete', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    delete process.env.LEARN_SSO_SERVER_SECRET
    const response = health()

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({
      ok: true,
      service: '@gogocash/cms',
      learnSso: 'configuration-error',
    })
  })

  it('never leaks the underlying configuration message to the caller', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    delete process.env.LEARN_SSO_SERVER_SECRET
    const body = JSON.stringify(await health().json())

    expect(body).not.toContain('LEARN_SSO_SERVER_SECRET')
    expect(body).not.toContain('32 characters')
  })
})
