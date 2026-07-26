import { describe, expect, it } from 'vitest'

import { DEFAULT_CMS_ORIGINS, buildAllowedOrigins } from './allowedOrigins'

describe('buildAllowedOrigins', () => {
  it('includes the Learn hub, production, beta, and preview origins by default', () => {
    const origins = buildAllowedOrigins()
    expect(origins).toContain('https://learn.gogocash.co')
    expect(origins).toContain('https://gogocash.co')
    expect(origins).toContain('https://beta.gogocash.co')
    expect(origins).toContain('https://preview.gogocash.co')
    expect(origins).toContain('https://preview-learn.gogocash.co')
  })

  it('appends PAYLOAD_CORS_ORIGINS entries, trimmed and de-duped', () => {
    const origins = buildAllowedOrigins({
      PAYLOAD_CORS_ORIGINS: ' https://extra.gogocash.co , https://gogocash.co ',
    })
    expect(origins).toContain('https://extra.gogocash.co')
    // an origin already in the defaults is not duplicated
    expect(origins.filter((origin) => origin === 'https://gogocash.co')).toHaveLength(1)
  })

  it('ignores empty or whitespace-only env values', () => {
    expect(buildAllowedOrigins({ PAYLOAD_CORS_ORIGINS: '' })).toEqual([...DEFAULT_CMS_ORIGINS])
    expect(buildAllowedOrigins({ PAYLOAD_CORS_ORIGINS: '  ,  ' })).toEqual([...DEFAULT_CMS_ORIGINS])
  })
})
