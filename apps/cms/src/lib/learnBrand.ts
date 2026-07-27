import { createBrandShell, type BrandShellEnvironment } from '@gogocash/brand-shell'

import { learnPublicOrigin } from './learnContent'
import { customerOrigin } from './learnSso'

function learnBrandEnvironment(): BrandShellEnvironment {
  const configured = process.env.GOGOCASH_ENV?.trim().toLowerCase()
  if (configured === 'local' || configured === 'preview' || configured === 'production') {
    return configured
  }

  const origin = learnPublicOrigin()
  if (origin.includes('localhost') || origin.includes('127.0.0.1')) return 'local'
  if (origin.includes('preview')) return 'preview'
  return 'production'
}

/**
 * Learn chrome shell. Hosted environments require GOGOCASH_CUSTOMER_ORIGIN
 * (same fail-loud contract as Learn SSO) so customer links never silently
 * fall back to a mismatched apex default.
 */
export function getLearnBrandShell() {
  const environment = learnBrandEnvironment()
  const learnOrigin = learnPublicOrigin()

  return createBrandShell({
    environment,
    customerOrigin: customerOrigin(),
    learnOrigin,
    currentOrigin: learnOrigin,
  })
}

export type LearnBrandShell = ReturnType<typeof getLearnBrandShell>
