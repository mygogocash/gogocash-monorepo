import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { AdminForwarderGuard } from '../../auth/admin-forwarder.guard';
import { AdminSessionController } from './admin-session.controller';
import { UserAdminService } from '../user-admin/user-admin-service';
import type { AdminSessionService } from './admin-session.service';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { RateLimitGuard } from '../../auth/rate-limit.guard';
import { RolesGuard } from '../roles.guard';
import { ROLES_KEY } from '../roles.decorator';

const ADMIN_ORIGIN = 'https://admin.gogocash.co';

function ctx(refresh: () => Promise<never> | Promise<unknown>) {
  const response = { cookie: jest.fn() } as unknown as Response & {
    cookie: jest.Mock;
  };
  const controller = new AdminSessionController(
    { refresh, revoke: jest.fn() } as unknown as AdminSessionService,
    // Cookie routes never touch UserAdminService; only mcp/exchange does.
    {} as unknown as UserAdminService,
  );
  const request = {
    headers: { origin: ADMIN_ORIGIN },
    cookies: { admin_refresh_token: 'presented' },
  } as unknown as Request;
  return { controller, request, response };
}

const clearedCookie = (response: { cookie: jest.Mock }) =>
  response.cookie.mock.calls.find(
    (call) => call[0] === 'admin_refresh_token' && call[2]?.maxAge === 0,
  );

describe('AdminSessionController refresh failure handling', () => {
  it('binds the cookie refresh endpoint to the web session channel', async () => {
    const refresh = jest.fn().mockResolvedValue({
      accessToken: 'access',
      refreshToken: 'rotated',
      refreshTtlSeconds: 604800,
    });
    const { controller, request, response } = ctx(refresh);

    await controller.refresh(request, response);

    expect(refresh).toHaveBeenCalledWith('presented', 'web');
  });

  it('clears the cookie when the credential itself is rejected', async () => {
    const { controller, request, response } = ctx(() =>
      Promise.reject(new UnauthorizedException('revoked')),
    );

    await expect(controller.refresh(request, response)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(clearedCookie(response)).toBeDefined();
  });

  /**
   * `refresh` reads the admin row from Mongo, so a transient outage surfaces on
   * the same path as a bad token. Clearing here would turn seconds of database
   * trouble into a forced re-login for every operator whose SPA happened to
   * renew during the window — destroying a valid credential because the SERVER
   * was at fault, not the caller.
   */
  it('PRESERVES the cookie when the failure is infrastructural', async () => {
    const { controller, request, response } = ctx(() =>
      Promise.reject(new ServiceUnavailableException('mongo down')),
    );

    await expect(controller.refresh(request, response)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(clearedCookie(response)).toBeUndefined();
  });

  it('refuses a non-admin origin before touching the session at all', async () => {
    const refresh = jest.fn();
    const response = { cookie: jest.fn() } as unknown as Response;
    const controller = new AdminSessionController(
      { refresh } as unknown as AdminSessionService,
      {} as unknown as UserAdminService,
    );

    await expect(
      controller.refresh(
        {
          headers: { origin: 'https://app.gogocash.co' },
          cookies: { admin_refresh_token: 'presented' },
        } as unknown as Request,
        response,
      ),
    ).rejects.toThrow();
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('AdminSessionController logout origin policy', () => {
  const controller = (revoke = jest.fn().mockResolvedValue(undefined)) => ({
    controller: new AdminSessionController(
      { revoke } as unknown as AdminSessionService,
      {} as unknown as UserAdminService,
    ),
    revoke,
  });

  it('revokes the presented web chain before clearing the cookie', async () => {
    const response = { cookie: jest.fn() } as unknown as Response & {
      cookie: jest.Mock;
    };
    const subject = controller();
    await subject.controller.logout(
      {
        headers: { origin: ADMIN_ORIGIN },
        cookies: { admin_refresh_token: 'web-refresh' },
      } as unknown as Request,
      response,
    );
    expect(subject.revoke).toHaveBeenCalledWith('web-refresh', 'web');
    expect(clearedCookie(response)).toBeDefined();
  });

  /**
   * A cross-site form POST needs no CORS approval, and the clearing Set-Cookie
   * applies whether or not the attacker can read the response. Without this,
   * any page could sign an operator out at a moment of its choosing.
   */
  it('refuses a foreign origin, so no outside page can force a sign-out', async () => {
    const response = { cookie: jest.fn() } as unknown as Response & {
      cookie: jest.Mock;
    };
    await expect(
      controller().controller.logout(
        { headers: { origin: 'https://evil.example' } } as unknown as Request,
        response,
      ),
    ).rejects.toThrow();
    expect(response.cookie).not.toHaveBeenCalled();
  });

  it('retains the cookie when chain-store uncertainty prevents revocation', async () => {
    const response = { cookie: jest.fn() } as unknown as Response & {
      cookie: jest.Mock;
    };
    const subject = controller(
      jest.fn().mockRejectedValue(new ServiceUnavailableException('mongo')),
    );

    await expect(
      subject.controller.logout(
        {
          headers: { origin: ADMIN_ORIGIN },
          cookies: { admin_refresh_token: 'web-refresh' },
        } as unknown as Request,
        response,
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(clearedCookie(response)).toBeUndefined();
  });
});

describe('AdminSessionController BFF logout', () => {
  const request = (overrides: Record<string, unknown> = {}) =>
    ({
      headers: { origin: ADMIN_ORIGIN },
      user: {
        sub: '507f1f77bcf86cd799439011',
        username: 'ops',
        session_channel: 'web',
        session_version: 3,
      },
      ...overrides,
    }) as unknown as Request;

  it('is access-token guarded and advances the authenticated account generation', async () => {
    const revokeAllForCurrentVersion = jest.fn().mockResolvedValue(undefined);
    const controller = new AdminSessionController(
      { revokeAllForCurrentVersion } as unknown as AdminSessionService,
      {} as unknown as UserAdminService,
    );

    await expect(controller.bffLogout(request())).resolves.toEqual({
      ok: true,
    });
    expect(revokeAllForCurrentVersion).toHaveBeenCalledWith(
      '507f1f77bcf86cd799439011',
      3,
    );
    expect(
      Reflect.getMetadata(
        '__guards__',
        AdminSessionController.prototype.bffLogout,
      ),
    ).toEqual(
      expect.arrayContaining([RateLimitGuard, AuthAdminGuard, RolesGuard]),
    );
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        AdminSessionController.prototype.bffLogout,
      ),
    ).toEqual(['viewer']);
  });

  it('rejects a non-web credential before changing any session generation', async () => {
    const revokeAllForCurrentVersion = jest.fn();
    const controller = new AdminSessionController(
      { revokeAllForCurrentVersion } as unknown as AdminSessionService,
      {} as unknown as UserAdminService,
    );

    await expect(
      controller.bffLogout(
        request({
          user: {
            sub: '507f1f77bcf86cd799439011',
            session_channel: 'mcp',
            session_version: 3,
          },
        }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(revokeAllForCurrentVersion).not.toHaveBeenCalled();
  });

  it('origin-gates the BFF mutation before advancing the session generation', async () => {
    const revokeAllForCurrentVersion = jest.fn();
    const controller = new AdminSessionController(
      { revokeAllForCurrentVersion } as unknown as AdminSessionService,
      {} as unknown as UserAdminService,
    );

    await expect(
      controller.bffLogout(
        request({ headers: { origin: 'https://app.gogocash.co' } }),
      ),
    ).rejects.toThrow();
    expect(revokeAllForCurrentVersion).not.toHaveBeenCalled();
  });
});

describe('AdminSessionController.accessExchange', () => {
  function makeAccessController({
    verifyWebAccessJwt = jest.fn(),
    loginByAccessEmail = jest.fn(),
  }: {
    verifyWebAccessJwt?: jest.Mock;
    loginByAccessEmail?: jest.Mock;
  } = {}) {
    const controller = new AdminSessionController(
      {} as unknown as AdminSessionService,
      { loginByAccessEmail } as unknown as UserAdminService,
    );
    controller.verifyWebAccessJwt = verifyWebAccessJwt;
    return { controller, verifyWebAccessJwt, loginByAccessEmail };
  }

  it('guards with AdminForwarderGuard before RateLimitGuard', () => {
    expect(
      Reflect.getMetadata(
        '__guards__',
        AdminSessionController.prototype.accessExchange,
      ),
    ).toEqual([AdminForwarderGuard, RateLimitGuard]);
  });

  it('exchanges a verified human Access JWT for a whitelisted web admin session', async () => {
    const expected = {
      _id: '507f1f77bcf86cd799439011',
      email: 'fronk.kunanon@gogocash.co',
      username: 'fronk.kunanon',
      role: 'superadmin',
      token: 'web-jwt',
      permissions: ['*'],
    };
    const verifyWebAccessJwt = jest
      .fn()
      .mockResolvedValue({ email: 'fronk.kunanon@gogocash.co' });
    const loginByAccessEmail = jest.fn().mockResolvedValue(expected);
    const { controller } = makeAccessController({
      verifyWebAccessJwt,
      loginByAccessEmail,
    });

    await expect(
      controller.accessExchange({ accessToken: 'valid-cf-access-jwt' }),
    ).resolves.toEqual(expected);
    expect(verifyWebAccessJwt).toHaveBeenCalledWith('valid-cf-access-jwt');
    expect(loginByAccessEmail).toHaveBeenCalledWith(
      'fronk.kunanon@gogocash.co',
    );
  });

  it('propagates 403 ADMIN_ACCESS_NOT_WHITELISTED for non-whitelisted Google emails', async () => {
    const verifyWebAccessJwt = jest
      .fn()
      .mockResolvedValue({ email: 'stranger@gogocash.co' });
    const loginByAccessEmail = jest.fn().mockRejectedValue(
      new ForbiddenException({
        code: 'ADMIN_ACCESS_NOT_WHITELISTED',
        message: 'This Google account is not whitelisted for GoGoCash Admin.',
      }),
    );
    const { controller } = makeAccessController({
      verifyWebAccessJwt,
      loginByAccessEmail,
    });

    await expect(
      controller.accessExchange({ accessToken: 'valid-cf-access-jwt' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects unverified Access JWTs without calling loginByAccessEmail', async () => {
    const verifyWebAccessJwt = jest
      .fn()
      .mockRejectedValue(new UnauthorizedException('bad'));
    const loginByAccessEmail = jest.fn();
    const { controller } = makeAccessController({
      verifyWebAccessJwt,
      loginByAccessEmail,
    });

    await expect(
      controller.accessExchange({ accessToken: 'bad-jwt' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(loginByAccessEmail).not.toHaveBeenCalled();
  });
});
