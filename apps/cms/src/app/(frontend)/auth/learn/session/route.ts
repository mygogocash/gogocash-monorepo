import { type NextRequest, NextResponse } from 'next/server'

import { fetchLearnProfile, learnSsoCookies, sessionCookie } from '@/lib/learnSso'

export const dynamic = 'force-dynamic'

const privateNoStoreHeaders = {
  'Cache-Control': 'private, no-store',
  Pragma: 'no-cache',
  'Referrer-Policy': 'no-referrer',
}

function deleteSessionCookie(response: NextResponse) {
  response.cookies.set(learnSsoCookies.session, '', {
    ...sessionCookie(0),
    expires: new Date(0),
    maxAge: 0,
  })
}

export async function GET(request: NextRequest) {
  const token = request.cookies.get(learnSsoCookies.session)?.value
  const checked = Boolean(request.cookies.get(learnSsoCookies.checked)?.value)
  if (!token) {
    return NextResponse.json({ authenticated: false, checked }, { headers: privateNoStoreHeaders })
  }

  try {
    const profile = await fetchLearnProfile(token)
    if (profile) {
      return NextResponse.json(profile, {
        headers: privateNoStoreHeaders,
      })
    }
  } catch {
    return NextResponse.json(
      { authenticated: false, checked: true, temporarilyUnavailable: true },
      {
        headers: privateNoStoreHeaders,
        status: 503,
      },
    )
  }

  const response = NextResponse.json(
    { authenticated: false, checked: false },
    { headers: privateNoStoreHeaders },
  )
  deleteSessionCookie(response)
  response.cookies.delete(learnSsoCookies.checked)
  return response
}
