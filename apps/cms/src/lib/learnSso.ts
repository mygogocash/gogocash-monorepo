import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * `__Host-` is refused by the browser unless the cookie is Secure, Path=/ and
 * carries no Domain, which is what stops a sibling *.gogocash.co origin from
 * planting one. The state and verifier cookies hold the CSRF and PKCE binding,
 * so they need that protection as much as the session cookie does. The prefix
 * is dropped locally, where cookies cannot be Secure over http://localhost.
 */
function hostLockedCookieName(name: string): string {
  return isHostedLearnSsoEnvironment() ? `__Host-${name}` : name
}

export const learnSsoCookies = {
  get checked() {
    return hostLockedCookieName('gogocash_learn_sso_checked')
  },
  get returnTo() {
    return hostLockedCookieName('gogocash_learn_sso_return')
  },
  get session() {
    return hostLockedCookieName('gogocash_learn_session')
  },
  get state() {
    return hostLockedCookieName('gogocash_learn_sso_state')
  },
  get verifier() {
    return hostLockedCookieName('gogocash_learn_sso_verifier')
  },
} as const

const WEEK_SECONDS = 7 * 24 * 60 * 60
const CHECKED_SECONDS = 10 * 60
const LOCAL_SERVER_SECRET = 'local-learn-sso-server-secret'
type LearnSsoEnvironment = 'local' | 'preview' | 'production'

const HOSTED_ORIGINS = {
  preview: {
    api: 'https://api-preview.gogocash.co',
    customer: 'https://preview.gogocash.co',
    learn: 'https://learn-preview.gogocash.co',
  },
  production: {
    api: 'https://api.gogocash.co',
    // The authenticated Expo web session lives in origin-scoped localStorage
    // on app.gogocash.co. Sending the handoff through the marketing apex would
    // make an already-signed-in customer appear signed out.
    customer: 'https://app.gogocash.co',
    learn: 'https://learn.gogocash.co',
  },
} as const

export type LearnSessionProfile = {
  authenticated: true
  user: {
    id: string
    displayName: string
    avatarUrl: string | null
    membershipTier: string | null
    wallet: {
      amount: string
      currency: 'THB'
    }
  }
}

class LearnSsoUpstreamError extends Error {
  constructor(public readonly status: number) {
    super(`Learn SSO upstream returned ${status}`)
    this.name = 'LearnSsoUpstreamError'
  }
}

function learnSsoEnvironment(): LearnSsoEnvironment {
  const normalize = (raw: string | undefined): LearnSsoEnvironment | null => {
    const value = raw?.trim().toLowerCase()
    if (value === 'staging' || value === 'preview') return 'preview'
    if (value === 'production') return 'production'
    if (value === 'local' || value === 'development' || value === 'test') return 'local'
    return null
  }
  const railwayValues = [
    process.env.RAILWAY_ENVIRONMENT_NAME,
    process.env.RAILWAY_ENVIRONMENT,
  ].filter((value): value is string => Boolean(value?.trim()))
  const configured = process.env.GOGOCASH_ENV?.trim()
  const values = [...railwayValues.map(normalize), normalize(configured)].filter(
    (value): value is LearnSsoEnvironment => Boolean(value),
  )
  const distinct = new Set(values)

  if (railwayValues.length > 0 && values.length === 0) {
    throw new Error('Learn SSO cannot identify this hosted Railway environment.')
  }
  if (configured && !normalize(configured)) {
    throw new Error('GOGOCASH_ENV must be local, preview, or production.')
  }
  if (distinct.size > 1) {
    throw new Error('Learn SSO environment identity is conflicting.')
  }
  if (values[0]) return values[0]
  if (process.env.NODE_ENV === 'production') {
    throw new Error('GOGOCASH_ENV is required when Learn runs with NODE_ENV=production.')
  }
  return 'local'
}

function isHostedLearnSsoEnvironment(): boolean {
  return learnSsoEnvironment() !== 'local'
}

export function learnSsoOrigin(): string {
  const environment = learnSsoEnvironment()
  if (environment !== 'local') {
    return requiredHostedOrigin(
      'PAYLOAD_PUBLIC_SERVER_URL',
      process.env.PAYLOAD_PUBLIC_SERVER_URL,
      HOSTED_ORIGINS[environment].learn,
    )
  }
  return localOrigin(process.env.PAYLOAD_PUBLIC_SERVER_URL, 'http://localhost:3002')
}

export function learnApiOrigin(): string {
  const environment = learnSsoEnvironment()
  if (environment !== 'local') {
    return requiredHostedOrigin(
      'GOGOCASH_API_URL',
      process.env.GOGOCASH_API_URL,
      HOSTED_ORIGINS[environment].api,
    )
  }
  return localOrigin(process.env.GOGOCASH_API_URL, 'http://localhost:8080')
}

export function learnServerSecret(): string {
  const configured = process.env.LEARN_SSO_SERVER_SECRET?.trim()
  if (isHostedLearnSsoEnvironment()) {
    if (!configured || configured.length < 32) {
      throw new Error(
        'LEARN_SSO_SERVER_SECRET must be at least 32 characters in hosted environments.',
      )
    }
    return configured
  }
  return configured || LOCAL_SERVER_SECRET
}

export function customerOrigin(): string {
  const environment = learnSsoEnvironment()
  if (environment !== 'local') {
    return requiredHostedOrigin(
      'GOGOCASH_CUSTOMER_ORIGIN',
      process.env.GOGOCASH_CUSTOMER_ORIGIN,
      HOSTED_ORIGINS[environment].customer,
    )
  }
  return localOrigin(process.env.GOGOCASH_CUSTOMER_ORIGIN, 'http://localhost:8081')
}

export function learnSsoCallbackUrl(): string {
  return `${learnSsoOrigin()}/auth/learn/callback`
}

export function validateLearnSsoConfiguration(): void {
  learnSsoEnvironment()
  learnSsoOrigin()
  customerOrigin()
  learnApiOrigin()
  learnServerSecret()
}

export function learnSsoHandoffUrl({
  codeChallenge,
  prompt,
  state,
}: {
  codeChallenge: string
  prompt?: 'login'
  state: string
}): string {
  const authorize = new URL('/learn-sso', customerOrigin())
  authorize.searchParams.set('state', state)
  authorize.searchParams.set('codeChallenge', codeChallenge)
  authorize.searchParams.set('redirectUri', learnSsoCallbackUrl())
  if (prompt === 'login') authorize.searchParams.set('prompt', prompt)
  return authorize.toString()
}

export function normalizeLearnReturnTo(value: string | null | undefined): string {
  if (!value?.startsWith('/') || value.startsWith('//')) return '/'
  try {
    const parsed = new URL(value, learnSsoOrigin())
    if (parsed.origin !== learnSsoOrigin()) return '/'
    return `${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return '/'
  }
}

export function randomBase64Url(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}

export function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

export function safeEquals(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left)
  const rightBuffer = Buffer.from(right)
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer)
}

export function privateCookie(maxAge: number) {
  return {
    httpOnly: true,
    maxAge,
    path: '/',
    sameSite: 'lax' as const,
    secure: isHostedLearnSsoEnvironment(),
  }
}

export const checkedCookie = () => privateCookie(CHECKED_SECONDS)
export const sessionCookie = (maxAge = WEEK_SECONDS) => privateCookie(maxAge)

export async function fetchLearnProfile(sessionToken: string): Promise<LearnSessionProfile | null> {
  const response = await fetch(`${learnApiOrigin()}/auth/learn-session/profile`, {
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      'X-Learn-Server-Secret': learnServerSecret(),
      'X-Learn-Session': sessionToken,
    },
    signal: AbortSignal.timeout(5_000),
  })
  // 401 is the member's Learn session being rejected — expire their cookie.
  // 403 is the API rejecting OUR shared server secret, which says nothing about
  // the member; treating it as expiry would delete every reader's session
  // during a secret rotation, so it falls through to the outage path below.
  if (response.status === 401) return null
  if (!response.ok) throw new LearnSsoUpstreamError(response.status)

  const data = (await response.json()) as Partial<LearnSessionProfile>
  if (
    data.authenticated !== true ||
    !data.user ||
    typeof data.user.id !== 'string' ||
    typeof data.user.displayName !== 'string' ||
    typeof data.user.wallet?.amount !== 'string' ||
    data.user.wallet.currency !== 'THB'
  ) {
    throw new LearnSsoUpstreamError(502)
  }
  return data as LearnSessionProfile
}

function requiredHostedOrigin(
  variable: string,
  rawValue: string | undefined,
  expected: string,
): string {
  const value = rawValue?.trim()
  if (!value) throw new Error(`${variable} is required for hosted Learn SSO.`)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error(`${variable} must be a valid HTTPS origin.`)
  }
  if (
    url.protocol !== 'https:' ||
    url.origin !== expected ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    url.username ||
    url.password
  ) {
    throw new Error(`${variable} must equal the canonical hosted origin ${expected}.`)
  }
  return url.origin
}

function localOrigin(rawValue: string | undefined, fallback: string): string {
  const value = rawValue?.trim()
  if (!value) return fallback
  try {
    const url = new URL(value)
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    ) {
      return fallback
    }
    return url.origin
  } catch {
    return fallback
  }
}
