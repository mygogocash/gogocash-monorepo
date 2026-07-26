import { type NextRequest, NextResponse } from 'next/server'

import {
  customerOrigin,
  learnApiOrigin,
  learnSsoCookies,
  learnSsoOrigin,
  learnServerSecret,
  sessionCookie,
} from '@/lib/learnSso'

export const dynamic = 'force-dynamic'

function deleteSessionCookie(response: NextResponse) {
  response.cookies.set(learnSsoCookies.session, '', {
    ...sessionCookie(0),
    expires: new Date(0),
    maxAge: 0,
  })
}

export async function POST(request: NextRequest) {
  const origin = request.headers.get('origin')
  if (origin !== learnSsoOrigin()) {
    return NextResponse.json(
      { error: 'Invalid request origin' },
      {
        headers: {
          'Cache-Control': 'no-store',
          Pragma: 'no-cache',
          'Referrer-Policy': 'no-referrer',
        },
        status: 403,
      },
    )
  }

  const token = request.cookies.get(learnSsoCookies.session)?.value
  if (!token) {
    return NextResponse.json(
      { error: 'Learn Center session is missing. Please sign in again.' },
      {
        headers: {
          'Cache-Control': 'no-store',
          Pragma: 'no-cache',
          'Referrer-Policy': 'no-referrer',
        },
        status: 401,
      },
    )
  }

  const returnTo = `${learnSsoOrigin()}/?loggedOut=1`
  try {
    const revoked = await fetch(`${learnApiOrigin()}/auth/learn-session/revoke`, {
      body: JSON.stringify({ returnTo }),
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Learn-Server-Secret': learnServerSecret(),
        'X-Learn-Session': token,
      },
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
    })

    if (!revoked.ok) {
      const response = NextResponse.json(
        {
          error:
            revoked.status === 401 || revoked.status === 403
              ? 'Learn Center session is invalid. Please sign in again.'
              : 'Logout is temporarily unavailable. Please try again.',
        },
        {
          headers: {
            'Cache-Control': 'no-store',
            Pragma: 'no-cache',
            'Referrer-Policy': 'no-referrer',
          },
          status: revoked.status === 401 || revoked.status === 403 ? revoked.status : 503,
        },
      )
      if (revoked.status === 401 || revoked.status === 403) {
        deleteSessionCookie(response)
        response.cookies.delete(learnSsoCookies.checked)
      }
      return response
    }

    const grant = (await revoked.json()) as {
      logoutState?: unknown
      returnTo?: unknown
    }
    if (
      typeof grant.logoutState !== 'string' ||
      grant.logoutState.length < 32 ||
      grant.returnTo !== returnTo
    ) {
      return NextResponse.json(
        { error: 'Logout is temporarily unavailable. Please try again.' },
        {
          headers: {
            'Cache-Control': 'no-store',
            Pragma: 'no-cache',
            'Referrer-Policy': 'no-referrer',
          },
          status: 503,
        },
      )
    }

    const customerLogout = new URL('/learn-sso', customerOrigin())
    customerLogout.searchParams.set('action', 'logout')
    customerLogout.searchParams.set('state', grant.logoutState)
    customerLogout.searchParams.set('returnTo', returnTo)
    const response = NextResponse.json(
      { logoutUrl: customerLogout.toString() },
      {
        headers: {
          'Cache-Control': 'no-store',
          Pragma: 'no-cache',
          'Referrer-Policy': 'no-referrer',
        },
      },
    )
    deleteSessionCookie(response)
    response.cookies.delete(learnSsoCookies.checked)
    return response
  } catch {
    return NextResponse.json(
      { error: 'Logout is temporarily unavailable. Please try again.' },
      {
        headers: {
          'Cache-Control': 'no-store',
          Pragma: 'no-cache',
          'Referrer-Policy': 'no-referrer',
        },
        status: 503,
      },
    )
  }
}
