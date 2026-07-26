import { NextResponse } from 'next/server'

import { validateLearnSsoConfiguration } from '@/lib/learnSso'

export const dynamic = 'force-dynamic'

export function GET() {
  try {
    validateLearnSsoConfiguration()
    return NextResponse.json({ ok: true, service: '@gogocash/cms' })
  } catch (error) {
    console.error('Learn CMS readiness configuration failed.', {
      error: error instanceof Error ? error.message : 'Unknown configuration error',
    })
    return NextResponse.json(
      { ok: false, service: '@gogocash/cms', status: 'configuration-error' },
      { status: 503 },
    )
  }
}
