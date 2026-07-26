import { describe, expect, it } from 'vitest'

import {
  buildLearnSecurityHeaders,
  learnSecurityHeaders,
  resolveLearnHostedFlag,
} from '../../next.config'

function headerMap(list: { key: string; value: string }[]) {
  return new Map(list.map(({ key, value }) => [key.toLowerCase(), value]))
}

function directives(csp: string) {
  return new Map(
    csp.split(';').map((part) => {
      const [name, ...rest] = part.trim().split(/\s+/)
      return [name, rest.join(' ')]
    }),
  )
}

describe('Learn global security headers', () => {
  const headers = headerMap(learnSecurityHeaders)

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
    const hosted = headerMap(
      buildLearnSecurityHeaders(true, 'https://api-preview.gogocash.co', 'https://preview.gogocash.co'),
    )
    expect(hosted.get('strict-transport-security')).toContain('max-age=31536000')
    expect(hosted.get('content-security-policy')).toContain('upgrade-insecure-requests')
  })

  // Regression: `hosted` is evaluated when next.config.ts loads during `next
  // build`, and the resulting headers are baked into routes-manifest.json. The
  // CMS Dockerfile did not forward GOGOCASH_ENV or RAILWAY_ENVIRONMENT_NAME as
  // build args, so the shipped image served hosted=false forever — meaning no
  // HSTS on production Learn, invisibly. NODE_ENV=production is set by the
  // Dockerfile itself, so it is the one signal that cannot go missing.
  describe('resolveLearnHostedFlag', () => {
    it('treats a production build as hosted even with no Railway or GOGOCASH_ENV signal', () => {
      expect(resolveLearnHostedFlag({ NODE_ENV: 'production' })).toBe(true)
    })

    it('recognises explicit hosted signals', () => {
      expect(resolveLearnHostedFlag({ GOGOCASH_ENV: 'preview' })).toBe(true)
      expect(resolveLearnHostedFlag({ GOGOCASH_ENV: 'production' })).toBe(true)
      expect(resolveLearnHostedFlag({ RAILWAY_ENVIRONMENT_NAME: 'preview' })).toBe(true)
    })

    it('stays unhosted for local development so http://localhost keeps working', () => {
      expect(resolveLearnHostedFlag({ NODE_ENV: 'development' })).toBe(false)
      expect(resolveLearnHostedFlag({})).toBe(false)
      expect(resolveLearnHostedFlag({ GOGOCASH_ENV: 'local' })).toBe(false)
    })
  })

  // Regression: the CSP previously asserted only 3 of 13 directives, so
  // form-action could be deleted and connect-src widened to * without any test
  // failing. These pin every directive that constrains the SSO callback origin.
  describe('content security policy directives', () => {
    const csp = directives(
      headerMap(
        buildLearnSecurityHeaders(
          true,
          'https://api.gogocash.co',
          'https://app.gogocash.co',
        ),
      ).get('content-security-policy')!,
    )

    it('locks the document and script origins down', () => {
      expect(csp.get('default-src')).toBe("'self'")
      expect(csp.get('base-uri')).toBe("'self'")
      expect(csp.get('object-src')).toBe("'none'")
      expect(csp.get('frame-ancestors')).toBe("'none'")
      expect(csp.get('script-src')).toBe("'self' 'unsafe-inline'")
    })

    it('restricts connect-src to self and the configured API origin only', () => {
      expect(csp.get('connect-src')).toBe("'self' https://api.gogocash.co")
      expect(csp.get('connect-src')).not.toContain('*')
    })

    // The Learn header search form posts cross-origin to the customer app, so
    // form-action must name that origin — but must not become a wildcard.
    it('permits form submission only to self and the customer origin', () => {
      const formAction = csp.get('form-action')
      expect(formAction).toBe("'self' https://app.gogocash.co")
      expect(formAction).not.toContain('*')
    })
  })
})
