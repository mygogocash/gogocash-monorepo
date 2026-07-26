import { type NextRequest, NextResponse } from 'next/server'

import {
  checkedCookie,
  learnApiOrigin,
  learnSsoCallbackUrl,
  learnSsoCookies,
  learnSsoOrigin,
  learnServerSecret,
  normalizeLearnReturnTo,
  safeEquals,
  sessionCookie,
} from '@/lib/learnSso'

export const dynamic = 'force-dynamic'

function clearTransientCookies(response: NextResponse) {
  response.cookies.delete(learnSsoCookies.state)
  response.cookies.delete(learnSsoCookies.verifier)
  response.cookies.delete(learnSsoCookies.returnTo)
}

function destination(returnTo: string, status?: string) {
  const target = new URL(normalizeLearnReturnTo(returnTo), learnSsoOrigin())
  if (status) target.searchParams.set('sso', status)
  return target
}

function protectedResponse(response: NextResponse) {
  response.headers.set('Referrer-Policy', 'no-referrer')
  response.headers.set('Cache-Control', 'no-store')
  response.headers.set('Pragma', 'no-cache')
  return response
}

function retrySignInResponse(returnTo: string, status = 503) {
  const retryUrl = new URL('/auth/learn/start', learnSsoOrigin())
  retryUrl.searchParams.set('returnTo', normalizeLearnReturnTo(returnTo))
  const safeRetryUrl = retryUrl.toString().replaceAll('&', '&amp;')
  return protectedResponse(
    new NextResponse(
      `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Sign-in interrupted | GoGoCash Learn Center</title>
  </head>
  <body style="margin:0;background:#f4f8f6;color:#173c32;font:16px/1.6 system-ui,sans-serif">
    <main style="max-width:36rem;margin:12vh auto;padding:2rem">
      <p style="color:#007f60;font-weight:700">GoGoCash Learn Center</p>
      <h1 style="font-size:2rem;line-height:1.2">Sign-in was interrupted</h1>
      <p>Your one-time sign-in request could not be completed. Start a new secure sign-in request to continue.</p>
      <a href="${safeRetryUrl}" style="display:inline-block;margin-top:1rem;border-radius:999px;background:#007f60;color:white;padding:.75rem 1.2rem;font-weight:700;text-decoration:none">Try signing in again</a>
    </main>
  </body>
</html>`,
      {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
        status,
      },
    ),
  )
}

export async function GET(request: NextRequest) {
  const expectedState = request.cookies.get(learnSsoCookies.state)?.value ?? ''
  const returnedState = request.nextUrl.searchParams.get('state') ?? ''
  const verifier = request.cookies.get(learnSsoCookies.verifier)?.value ?? ''
  const returnTo = request.cookies.get(learnSsoCookies.returnTo)?.value ?? '/'

  if (!expectedState || !returnedState || !safeEquals(expectedState, returnedState)) {
    const response = NextResponse.redirect(destination(returnTo, 'invalid-state'))
    // Settle as a guest rather than leaving `checked` unset: the header treats a
    // missing `checked` cookie as "not yet probed" and restarts the handoff, so
    // a browser that cannot persist the state cookie would loop between the two
    // origins indefinitely.
    response.cookies.set(learnSsoCookies.checked, 'guest', checkedCookie())
    clearTransientCookies(response)
    return protectedResponse(response)
  }

  if (request.nextUrl.searchParams.get('guest') === '1') {
    const response = NextResponse.redirect(destination(returnTo))
    response.cookies.set(learnSsoCookies.checked, 'guest', checkedCookie())
    clearTransientCookies(response)
    return protectedResponse(response)
  }

  const code = request.nextUrl.searchParams.get('code') ?? ''
  if (!code || !verifier) {
    const response = NextResponse.redirect(destination(returnTo, 'failed'))
    clearTransientCookies(response)
    return protectedResponse(response)
  }

  try {
    const exchange = await fetch(`${learnApiOrigin()}/auth/learn-sso/exchange`, {
      body: JSON.stringify({
        code,
        codeVerifier: verifier,
        redirectUri: learnSsoCallbackUrl(),
      }),
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Learn-Server-Secret': learnServerSecret(),
      },
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
    })
    if (!exchange.ok) {
      const response = retrySignInResponse(
        returnTo,
        exchange.status === 401 || exchange.status === 403 ? exchange.status : 503,
      )
      if (exchange.status === 401 || exchange.status === 403) {
        clearTransientCookies(response)
      }
      return response
    }

    const payload = (await exchange.json()) as {
      expiresIn?: number
      sessionToken?: string
    }
    if (
      !payload.sessionToken ||
      typeof payload.sessionToken !== 'string' ||
      payload.sessionToken.length < 32
    ) {
      return retrySignInResponse(returnTo)
    }

    const maxAge =
      typeof payload.expiresIn === 'number' && payload.expiresIn > 0
        ? Math.min(payload.expiresIn, 7 * 24 * 60 * 60)
        : 7 * 24 * 60 * 60
    const response = NextResponse.redirect(destination(returnTo))
    response.cookies.set(learnSsoCookies.session, payload.sessionToken, sessionCookie(maxAge))
    response.cookies.set(learnSsoCookies.checked, 'signed-in', sessionCookie(maxAge))
    clearTransientCookies(response)
    return protectedResponse(response)
  } catch {
    return retrySignInResponse(returnTo)
  }
}
