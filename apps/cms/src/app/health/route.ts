import { NextResponse } from 'next/server'

import { validateLearnSsoConfiguration } from '@/lib/learnSso'

export const dynamic = 'force-dynamic'

/**
 * Container liveness for the Learn CMS.
 *
 * Railway gates deploys on this path (apps/cms/railway.json healthcheckPath).
 * The Learn content site serves perfectly well without SSO configured, so an
 * incomplete SSO setup is reported here rather than failing the healthcheck —
 * otherwise a single missing auth variable rolls back the entire public site.
 * The SSO routes themselves still fail closed.
 */
export function GET() {
  let learnSso: 'ready' | 'configuration-error' = 'ready'

  try {
    validateLearnSsoConfiguration()
  } catch (error) {
    learnSso = 'configuration-error'
    console.error('Learn CMS SSO configuration is incomplete.', {
      error: error instanceof Error ? error.message : 'Unknown configuration error',
    })
  }

  return NextResponse.json({ ok: true, service: '@gogocash/cms', learnSso })
}
