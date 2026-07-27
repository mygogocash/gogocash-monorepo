import { afterEach, describe, expect, it, vi } from 'vitest'

describe('getLearnBrandShell', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('getLearnBrandShell > given hosted production without GOGOCASH_CUSTOMER_ORIGIN > then throws', async () => {
    vi.stubEnv('GOGOCASH_ENV', 'production')
    vi.stubEnv('GOGOCASH_CUSTOMER_ORIGIN', '')
    vi.stubEnv('PAYLOAD_PUBLIC_SERVER_URL', 'https://learn.gogocash.co')

    const { getLearnBrandShell } = await import('./learnBrand')
    expect(() => getLearnBrandShell()).toThrow(/GOGOCASH_CUSTOMER_ORIGIN/)
  })

  it('getLearnBrandShell > given production with canonical customer origin > then resolves app privacy absolute', async () => {
    vi.stubEnv('GOGOCASH_ENV', 'production')
    vi.stubEnv('GOGOCASH_CUSTOMER_ORIGIN', 'https://app.gogocash.co')
    vi.stubEnv('PAYLOAD_PUBLIC_SERVER_URL', 'https://learn.gogocash.co')

    const { getLearnBrandShell } = await import('./learnBrand')
    const shell = getLearnBrandShell()
    const privacy = shell.footer.sections
      .flatMap((section) => section.items)
      .find((item) => item.label === 'Privacy Policy')

    expect(privacy?.href).toBe('https://app.gogocash.co/privacy-policy')
    expect(shell.assets.questHeader.sourceHints.web).toBe('/brand/quest-header.png')
  })

  it('getLearnBrandShell > given local without customer origin > then falls back without throwing', async () => {
    vi.stubEnv('GOGOCASH_ENV', 'local')
    vi.stubEnv('GOGOCASH_CUSTOMER_ORIGIN', '')
    vi.stubEnv('PAYLOAD_PUBLIC_SERVER_URL', 'http://localhost:3002')

    const { getLearnBrandShell } = await import('./learnBrand')
    expect(() => getLearnBrandShell()).not.toThrow()
    const shell = getLearnBrandShell()
    expect(shell.origins.customer).toBe('http://localhost:8081')
  })
})
