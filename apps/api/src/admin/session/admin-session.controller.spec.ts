import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { AdminSessionController } from './admin-session.controller';
import type { AdminSessionService } from './admin-session.service';

const ADMIN_ORIGIN = 'https://admin.gogocash.co';

function ctx(refresh: () => Promise<never> | Promise<unknown>) {
  const response = { cookie: jest.fn() } as unknown as Response & {
    cookie: jest.Mock;
  };
  const controller = new AdminSessionController({
    refresh,
  } as unknown as AdminSessionService);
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
    const controller = new AdminSessionController({
      refresh,
    } as unknown as AdminSessionService);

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
  const controller = () =>
    new AdminSessionController({} as unknown as AdminSessionService);

  it('clears the cookie for the admin origin', () => {
    const response = { cookie: jest.fn() } as unknown as Response & {
      cookie: jest.Mock;
    };
    controller().logout(
      { headers: { origin: ADMIN_ORIGIN } } as unknown as Request,
      response,
    );
    expect(clearedCookie(response)).toBeDefined();
  });

  /**
   * A cross-site form POST needs no CORS approval, and the clearing Set-Cookie
   * applies whether or not the attacker can read the response. Without this,
   * any page could sign an operator out at a moment of its choosing.
   */
  it('refuses a foreign origin, so no outside page can force a sign-out', () => {
    const response = { cookie: jest.fn() } as unknown as Response & {
      cookie: jest.Mock;
    };
    expect(() =>
      controller().logout(
        { headers: { origin: 'https://evil.example' } } as unknown as Request,
        response,
      ),
    ).toThrow();
    expect(response.cookie).not.toHaveBeenCalled();
  });
});
