import { createBrandShell, type BrandShellEnvironment } from '@gogocash/brand-shell'

import { learnPublicOrigin } from './learnContent'

function configuredOrigin(value: string | undefined): string | undefined {
  const candidate = value?.trim()
  if (!candidate) return undefined
  try {
    return new URL(candidate).origin
  } catch {
    return undefined
  }
}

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

export function getLearnBrandShell() {
  return createBrandShell({
    environment: learnBrandEnvironment(),
    customerOrigin: configuredOrigin(process.env.GOGOCASH_CUSTOMER_ORIGIN),
    learnOrigin: learnPublicOrigin(),
  })
}

export type LearnBrandShell = ReturnType<typeof getLearnBrandShell>
