import { describe, expect, it } from 'vitest'

import { buildLearnSecurityHeaders, learnSecurityHeaders } from '../../next.config'

describe('Learn global security headers', () => {
  const headers = new Map(learnSecurityHeaders.map(({ key, value }) => [key.toLowerCase(), value]))

  it('denies framing and applies a restrictive public-site CSP', () => {
    expect(headers.get('x-frame-options')).toBe('DENY')
    expect(headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(headers.get('content-security-policy')).toContain("object-src 'none'")
  })

  it('uses no-referrer and nosniff across Learn and auth callbacks', () => {
    expect(headers.get('referrer-policy')).toBe('no-referrer')
    expect(headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('adds HSTS and mixed-content upgrading in hosted environments', () => {
    const hosted = new Map(
      buildLearnSecurityHeaders(true, 'https://api-preview.gogocash.co').map(({ key, value }) => [
        key.toLowerCase(),
        value,
      ]),
    )
    expect(hosted.get('strict-transport-security')).toContain('max-age=31536000')
    expect(hosted.get('content-security-policy')).toContain('upgrade-insecure-requests')
  })
})
