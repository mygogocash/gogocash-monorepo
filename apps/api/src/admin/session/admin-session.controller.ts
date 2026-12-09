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
  ValidationPipe,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';

import { AdminForwarderGuard } from '../../auth/admin-forwarder.guard';
import { RateLimit } from '../../auth/rate-limit.decorator';
import { RateLimitGuard } from '../../auth/rate-limit.guard';
import {
  ADMIN_REFRESH_COOKIE,
  buildAdminRefreshClearCookie,
  buildAdminRefreshCookie,
} from './admin-session-cookie';
import { isAdminSessionOrigin } from './admin-session-origin';
import {
  AdminMcpExchangeDto,
  isAdminMcpSessionEnabled,
  isAdminMcpWritesEnabled,
} from './admin-mcp-session';
import { AdminAccessExchangeDto } from './admin-web-access';
import {
  type AccessJwtVerifier,
  verifyAccessJwtFromEnv,
  verifyWebAccessJwtFromEnv,
} from './access-jwt';
import {
  ADMIN_ACCESS_TTL,
  ADMIN_WEB_SESSION_CHANNEL,
  AdminSessionService,
} from './admin-session.service';
import { UserAdminService } from '../user-admin/user-admin-service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { requireAdminActor } from '../activity/admin-activity.actor';
import { RolesGuard } from '../roles.guard';
import { Roles } from '../roles.decorator';

type GuardedAdminSessionRequest = Request & {
  user?: {
    session_channel?: unknown;
    session_version?: unknown;
  };
};

/**
 * Admin session lifecycle. Mounted at `/admin/session` so it matches
 * ADMIN_REFRESH_COOKIE_PATH — the cookie is path-scoped, so the browser only
 * attaches it to these two routes and never to ordinary admin API calls.
 *
 * Refresh-cookie routes intentionally carry no access-token guard: their
 * presented refresh credential is the authority. The BFF logout route is the
 * exception; it is explicitly guarded because the stateless NextAuth cookie
 * can identify its Nest bearer only through the BFF proxy.
 */
@ApiTags('Admin session')
@Controller('admin/session')
export class AdminSessionController {
  /**
   * Not a Nest constructor param. A function-type third dependency is emitted
   * as `Object` under SWC metadata and breaks admin-session boot.
   */
  verifyAccessJwt: AccessJwtVerifier = verifyAccessJwtFromEnv;
  verifyWebAccessJwt: AccessJwtVerifier = verifyWebAccessJwtFromEnv;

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
      tokens = await this.sessions.refresh(
        presented ?? '',
        ADMIN_WEB_SESSION_CHANNEL,
      );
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
   * Exchange a Cloudflare Access JWT for a 15-minute admin access token.
   * 404 when the MCP session kill switch is off so a disabled route is not
   * a credential oracle. Unknown emails get the same 401 as a bad JWT.
   */
  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 60 })
  @ApiOperation({
    summary:
      'Exchange a Cloudflare Access JWT for a short-lived admin access token (MCP).',
  })
  @Post('mcp/exchange')
  async mcpExchange(
    @Body(new ValidationPipe({ transform: true, whitelist: true }))
    body: AdminMcpExchangeDto,
  ) {
    if (!isAdminMcpSessionEnabled()) {
      throw new NotFoundException();
    }

    const identity = await this.verifyAccessJwt(body.accessToken);
    const admin = await this.userAdmins.findByEmail(identity.email);
    if (!admin) {
      throw new UnauthorizedException(
        'Your admin session is no longer valid. Please sign in again.',
      );
    }

    if (admin._id == null) {
      throw new UnauthorizedException(
        'Your admin session is no longer valid. Please sign in again.',
      );
    }
    const tokens = this.sessions.issueMcpAccessToken({
      _id: admin._id,
      email: admin.email,
      username: admin.username,
      role: admin.role,
      session_version: admin.session_version,
    });
    return {
      token: tokens.accessToken,
      expires_in: ADMIN_ACCESS_TTL,
      writes_enabled: isAdminMcpWritesEnabled(),
    };
  }

  /**
   * Exchange a human Cloudflare Access JWT (Google Workspace or Passkey) for
   * a whitelisted web admin session. Forwarder-secret gated and never creates
   * unwhitelisted accounts.
   */
  @UseGuards(AdminForwarderGuard, RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 30 })
  @ApiOperation({
    summary:
      'Exchange a verified human Cloudflare Access JWT for a whitelisted web admin session.',
  })
  @Post('access/exchange')
  async accessExchange(
    @Body(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    body: AdminAccessExchangeDto,
  ) {
    const identity = await this.verifyWebAccessJwt(body.accessToken);
    return this.userAdmins.loginByAccessEmail(identity.email);
  }

  @UseGuards(RateLimitGuard, AuthAdminGuard, RolesGuard)
  @Roles('viewer')
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiOperation({
    summary:
      'Revoke the current BFF admin bearer before deleting its NextAuth cookie.',
  })
  @Post('bff/logout')
  async bffLogout(@Req() request: GuardedAdminSessionRequest) {
    if (!isAdminSessionOrigin(request.headers.origin)) {
      throw new ForbiddenException(
        'This endpoint may only be called from the admin application.',
      );
    }

    const actor = requireAdminActor(request);
    const claims = request.user;
    const sessionVersion = claims?.session_version;
    if (
      claims?.session_channel !== ADMIN_WEB_SESSION_CHANNEL ||
      typeof sessionVersion !== 'number' ||
      !Number.isSafeInteger(sessionVersion) ||
      sessionVersion < 0
    ) {
      throw new UnauthorizedException(
        'Your admin session is no longer valid. Please sign in again.',
      );
    }

    // The current BFF carries a long-lived Nest bearer inside a stateless
    // NextAuth JWT, not a server-side refresh chain. Advancing the account
    // generation is therefore the only authoritative logout boundary.
    await this.sessions.revokeAllForCurrentVersion(actor.id, sessionVersion);
    return { ok: true };
  }

  @UseGuards(RateLimitGuard)
  @RateLimit({ windowMs: 60_000, max: 20 })
  @ApiOperation({ summary: 'Clear the admin refresh cookie for this browser.' })
  @Post('logout')
  async logout(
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

    const presented = (request.cookies as Record<string, string> | undefined)?.[
      ADMIN_REFRESH_COOKIE
    ];
    if (presented) {
      try {
        await this.sessions.revoke(presented, ADMIN_WEB_SESSION_CHANNEL);
      } catch (error) {
        // Invalid/expired already means unusable. On infrastructure
        // uncertainty retain the cookie so the operator can retry instead of
        // discarding the only handle to a copied still-live token.
        if (!(error instanceof UnauthorizedException)) throw error;
      }
    }

    // A stable web lineage ends only this browser session through a durable
    // tombstone, regardless of the staged login-persistence flag. Only a truly
    // chainless legacy token falls back to bumping session_version and ending
    // every admin session, because it cannot identify one device safely.
    const cleared = buildAdminRefreshClearCookie({
      secure: this.useSecureCookies,
    });
    response.cookie(cleared.name, cleared.value, cleared.options);
    return { ok: true };
  }
}
