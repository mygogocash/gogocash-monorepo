import {
  Body,
  Controller,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { RateLimit } from '../../auth/rate-limit.decorator';
import { RateLimitGuard } from '../../auth/rate-limit.guard';
import {
  ADMIN_REFRESH_COOKIE,
  buildAdminRefreshClearCookie,
  buildAdminRefreshCookie,
} from './admin-session-cookie';
import { isAdminSessionOrigin } from './admin-session-origin';
import {
  AdminNativeLoginDto,
  AdminNativeRefreshDto,
  isAdminNativeSessionEnabled,
  isAdminNativeWritesEnabled,
} from './admin-native-session';
import { ADMIN_ACCESS_TTL, AdminSessionService } from './admin-session.service';
import { UserAdminService } from '../user-admin/user-admin-service';

/**
 * Admin session lifecycle. Mounted at `/admin/session` so it matches
 * ADMIN_REFRESH_COOKIE_PATH — the cookie is path-scoped, so the browser only
 * attaches it to these two routes and never to ordinary admin API calls.
 *
 * Intentionally carries NO admin auth guard. The refresh cookie IS the
 * credential here, and by design the caller's access token has usually just
 * expired — requiring a valid one would make the endpoint useless. Rate limited
 * instead, because it is unauthenticated and reachable.
 */
@ApiTags('Admin session')
@Controller('admin/session')
export class AdminSessionController {
  constructor(
    private readonly sessions: AdminSessionService,
    private readonly userAdmins: UserAdminService,
  ) {}

  /**
   * Never infer `secure` from a request header. `X-Forwarded-Proto` and friends
   * are attacker-supplied, so trusting one would let a caller downgrade the
   * cookie to plaintext. Server configuration only.
   */
  private get useSecureCookies(): boolean {
    return process.env.NODE_ENV === 'production';
  }

  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiOperation({
    summary:
      'Exchange the httpOnly refresh cookie for a new short-lived access token.',
  })
  @Post('refresh')
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    // The cookie alone is NOT sufficient authority to mint an access token.
    // CORS here runs `credentials: true` over an allowlist that deliberately
    // includes CUSTOMER origins, and SameSite=Strict does not separate
    // app.gogocash.co from admin.gogocash.co because they are the same SITE.
    // Without this, script on the customer app could call refresh with
    // `credentials: 'include'` and read an admin token out of the response —
    // turning a customer-app XSS into an admin session.
    if (!isAdminSessionOrigin(request.headers.origin)) {
      throw new ForbiddenException(
        'This endpoint may only be called from the admin application.',
      );
    }

    const presented = (request.cookies as Record<string, string> | undefined)?.[
      ADMIN_REFRESH_COOKIE
    ];

    let tokens;
    try {
      tokens = await this.sessions.refresh(presented ?? '');
    } catch (error) {
      // Clear the cookie ONLY when the credential itself is bad. A rejected
      // refresh means this browser's cookie is worthless, so clearing it gives
      // the SPA a clean signed-out state instead of retrying forever.
      //
      // An INFRASTRUCTURE failure is the opposite case and must not be
      // conflated with it: `refresh` reads the admin row from Mongo, so a
      // transient outage surfaces here too. Clearing on that would convert a
      // few seconds of database trouble into a forced re-login for every
      // operator whose SPA happened to renew during the window — destroying a
      // valid credential because the server, not the caller, was at fault.
      if (error instanceof UnauthorizedException) {
        const cleared = buildAdminRefreshClearCookie({
          secure: this.useSecureCookies,
        });
        response.cookie(cleared.name, cleared.value, cleared.options);
      }
      throw error;
    }

    const rotated = buildAdminRefreshCookie(tokens.refreshToken, {
      secure: this.useSecureCookies,
    });
    response.cookie(rotated.name, rotated.value, rotated.options);

    // Only the access token crosses into JavaScript. The refresh token exists
    // solely in the Set-Cookie header and is never present in a response body.
    //
    // `expires_in` describes the token in THIS response — the 15-minute access
    // token. It previously reported the refresh lifetime (7 or 30 DAYS), so a
    // client scheduling renewal from it would sit idle for weeks while every
    // protected request 401'd, and the operator would appear to be signed out
    // rather than silently refreshed. The refresh lifetime is still available,
    // under a name that says what it is.
    return {
      token: tokens.accessToken,
      expires_in: ADMIN_ACCESS_TTL,
      refresh_expires_in: tokens.refreshTtlSeconds,
    };
  }

  /**
   * Native login. Validates credentials through the same UserAdminService path
   * as POST /admin/login, then issues session tokens and returns BOTH in the
   * body — a native client has no cookie jar we are willing to rely on.
   *
   * The token returned here is `issueTokens().accessToken`, which lives 15
   * minutes. It is NOT the token UserAdminService.login() puts in its own
   * response body: that one is signed for 7 or 30 days, and shipping a
   * week-long admin bearer to a device would defeat the entire point of the
   * short-token-plus-refresh design. `result.token` is deliberately discarded.
   *
   * Takes no @Res(), so this handler structurally cannot emit Set-Cookie. That
   * matters more on native than it looks: React Native's ambient cookie jar
   * (NSURLSession / OkHttp) would otherwise persist admin_refresh_token and
   * attach it to every subsequent request to this host — a second, invisible
   * copy of the credential that no logout path clears.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 5 })
  @ApiOperation({
    summary: 'Sign in and receive session tokens in the body (native clients).',
  })
  @Post('native/login')
  async nativeLogin(@Body() body: AdminNativeLoginDto) {
    if (!isAdminNativeSessionEnabled()) {
      throw new NotFoundException();
    }

    const admin = await this.userAdmins.login({
      email: body.email,
      password: body.password,
    });

    // rememberMe is absent from AdminNativeLoginDto by design, so a native
    // session is always the 7-day refresh window, never 30.
    const tokens = this.sessions.issueTokens(
      admin as unknown as { _id: unknown; session_version?: number },
      { rememberMe: false },
    );

    return {
      token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      expires_in: ADMIN_ACCESS_TTL,
      refresh_expires_in: tokens.refreshTtlSeconds,
      // Reported, not assumed. A client that never hears `true` does not write,
      // and this is server-controlled so it can be revoked without a rebuild.
      writes_enabled: isAdminNativeWritesEnabled(),
      admin: {
        _id: String((admin as { _id?: unknown })._id ?? ''),
        email: (admin as { email?: string }).email,
        username: (admin as { username?: string }).username,
        role: (admin as { role?: string }).role,
      },
    };
  }

  /**
   * Native refresh. The token arrives in the BODY, not a cookie, and the
   * rotated one is returned in the body for the client to place in secure
   * storage. See admin-native-session.ts for why the origin gate is both
   * impossible and unnecessary on this path.
   *
   * Rate limited exactly as the cookie route: it is unauthenticated and
   * reachable, and a lower ceiling here would be a free oracle.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiOperation({
    summary:
      'Exchange a stored refresh token for a new access token (native clients).',
  })
  @Post('native/refresh')
  async nativeRefresh(@Body() body: AdminNativeRefreshDto) {
    // 404 rather than 403: a disabled route must not advertise that it exists.
    if (!isAdminNativeSessionEnabled()) {
      throw new NotFoundException();
    }

    const tokens = await this.sessions.refresh(body.refreshToken);

    // The rotated refresh token IS returned here, unlike the cookie route
    // where it exists only in a Set-Cookie header. That is the whole point of
    // this endpoint, and the reason it must stay unavailable to browsers.
    return {
      token: tokens.accessToken,
      refresh_token: tokens.refreshToken,
      expires_in: ADMIN_ACCESS_TTL,
      refresh_expires_in: tokens.refreshTtlSeconds,
      // Re-reported on every refresh, so revoking the flag takes effect within
      // one access-token lifetime rather than at the next sign-in.
      writes_enabled: isAdminNativeWritesEnabled(),
    };
  }

  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiOperation({ summary: 'Clear the admin refresh cookie for this browser.' })
  @Post('logout')
  logout(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    // Origin-gated, same as refresh. This route grants nothing, which is why it
    // was first left open — but that reasoning missed the direction of the
    // attack. A cross-site FORM post needs no CORS approval, and the clearing
    // `Set-Cookie` takes effect whether or not the attacker can read the
    // response, so any page could sign an operator out at a moment of its
    // choosing — mid-approval, repeatedly. Denial of service, not escalation,
    // but still an outsider controlling an operator's session.
    //
    // This does not conflict with "sign-out must work from a broken session":
    // the check reads the Origin header and never the session, so it holds for
    // an expired, revoked or absent credential alike.
    if (!isAdminSessionOrigin(request.headers.origin)) {
      throw new ForbiddenException(
        'This endpoint may only be called from the admin application.',
      );
    }

    // Clearing a cookie that is absent or invalid is a no-op, so no
    // authentication is required beyond the origin.
    //
    // This ends the session for THIS BROWSER only. Ending it everywhere is a
    // session_version bump on the stored row — see AdminSessionService.refresh.
    const cleared = buildAdminRefreshClearCookie({
      secure: this.useSecureCookies,
    });
    response.cookie(cleared.name, cleared.value, cleared.options);
    return { ok: true };
  }
}
