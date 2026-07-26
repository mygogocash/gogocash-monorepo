import { type NextRequest, NextResponse } from 'next/server'

import {
  learnSsoCookies,
  learnSsoHandoffUrl,
  normalizeLearnReturnTo,
  pkceChallenge,
  privateCookie,
  randomBase64Url,
} from '@/lib/learnSso'

export const dynamic = 'force-dynamic'

export function GET(request: NextRequest) {
  const state = randomBase64Url()
  const verifier = randomBase64Url(48)
  const returnTo = normalizeLearnReturnTo(request.nextUrl.searchParams.get('returnTo'))
  const prompt = request.nextUrl.searchParams.get('prompt') === 'login' ? 'login' : undefined
  const authorize = learnSsoHandoffUrl({
    codeChallenge: pkceChallenge(verifier),
    prompt,
    state,
  })

  const response = NextResponse.redirect(authorize)
  response.cookies.set(learnSsoCookies.state, state, privateCookie(5 * 60))
  response.cookies.set(learnSsoCookies.verifier, verifier, privateCookie(5 * 60))
  response.cookies.set(learnSsoCookies.returnTo, returnTo, privateCookie(5 * 60))
  response.headers.set('Referrer-Policy', 'no-referrer')
  response.headers.set('Cache-Control', 'no-store')
  response.headers.set('Pragma', 'no-cache')
  return response
}
