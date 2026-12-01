import {
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { ADMIN_ACCESS_TOKEN_TYPE } from './session/admin-session.service';
import type {
  AdminGuardAccountRow,
  AdminGuardAccountsPort,
} from './user-admin/admin-guard-accounts.port';

/**
 * #6402 Part 15: the admin auth guard on its port, in CI. The recorded spec
 * (`jwt-auth-admin.guard.recorded.mongo.spec.ts`) proves the same on a real
 * replica set and skips in CI. These pin what the guard does with the port:
 * the subject it hands over, once per request; the identity it writes over
 * the claims; and that a failed read still refuses the request as
 * unavailable (fail closed), never as an unknown admin.
 */
const ADMIN_HEX = '15ac00000000000000000002';

function context(authorization?: string) {
  const req: {
    headers: Record<string, string>;
    method: string;
    user?: unknown;
  } = {
    headers: authorization === undefined ? {} : { authorization },
    method: 'GET',
  };
  return {
    ctx: {
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => 'handler',
      getClass: () => 'class',
    } as never,
    req,
  };
}

/** The access claims the session service signs, for a web session. */
const claims = (over: Record<string, unknown> = {}) => ({
  sub: ADMIN_HEX,
  typ: ADMIN_ACCESS_TOKEN_TYPE,
  session_channel: 'web',
  email: 'token@example.invalid',
  username: 'Token Name',
  role: 'superadmin',
  session_version: 3,
  ...over,
});

/** The guard over `port`, with a token that verifies to `verified` (or throws it). */
function guardOn(
  port: Pick<AdminGuardAccountsPort, 'findAdminForRequest'>,
  verified: Record<string, unknown> | Error,
  isPublic = false,
) {
  const verify = jest.fn(() => {
    if (verified instanceof Error) throw verified;
    return verified;
  });
  return new AuthAdminGuard(
    { verify } as never,
    { getAllAndOverride: jest.fn().mockReturnValue(isPublic) } as never,
    port as AdminGuardAccountsPort,
  );
}

describe('AuthAdminGuard on its port (#6402 Part 15)', () => {
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorLog.mockRestore();
  });

  it('hands the port the subject trimmed, once per request, and writes the stored identity over the claims', async () => {
    const row: AdminGuardAccountRow = {
      _id: new Types.ObjectId(ADMIN_HEX),
      email: 'stored@example.invalid',
      username: 'Stored Name',
      role: 'viewer',
      session_version: 3,
      scope: { kind: 'country', countryCodes: ['TH'] },
    };
    const findAdminForRequest = jest.fn().mockResolvedValue(row);
    const guard = guardOn(
      { findAdminForRequest },
      claims({ sub: ` ${ADMIN_HEX} ` }),
    );
    const first = context('Bearer signed.token');
    const second = context('Bearer signed.token');
    await expect(guard.canActivate(first.ctx)).resolves.toBe(true);
    await expect(guard.canActivate(second.ctx)).resolves.toBe(true);
    expect(findAdminForRequest.mock.calls).toEqual([[ADMIN_HEX], [ADMIN_HEX]]);
    expect(first.req.user).toStrictEqual({
      ...claims(),
      sub: ADMIN_HEX,
      email: 'stored@example.invalid',
      username: 'Stored Name',
      role: 'viewer',
      session_version: 3,
      scope: { kind: 'country', countryCodes: ['TH'] },
    });
  });

  it('refuses with 503 and logs the store message when the read fails: a failed read is never an unknown admin', async () => {
    const guard = guardOn(
      {
        findAdminForRequest: jest
          .fn()
          .mockRejectedValue(new Error('store unreachable')),
      },
      claims(),
    );
    const { ctx, req } = context('Bearer signed.token');
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(req.user).toBeUndefined();
    expect(errorLog.mock.calls).toEqual([
      ['Admin session lookup failed: store unreachable'],
    ]);
  });

  it('logs a failure that is not an Error as unknown, and still refuses with 503', async () => {
    const guard = guardOn(
      { findAdminForRequest: jest.fn().mockRejectedValue('store unreachable') },
      claims(),
    );
    await expect(
      guard.canActivate(context('Bearer signed.token').ctx),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(errorLog.mock.calls).toEqual([
      ['Admin session lookup failed: unknown error'],
    ]);
  });

  it('refuses with 401, and logs nothing, when the port answers no account', async () => {
    const guard = guardOn(
      { findAdminForRequest: jest.fn().mockResolvedValue(null) },
      claims(),
    );
    const { ctx, req } = context('Bearer signed.token');
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(req.user).toBeUndefined();
    expect(errorLog).not.toHaveBeenCalled();
  });

  it('reads nothing for a public route, a missing or unverifiable token, or a subject that is not an id', async () => {
    const findAdminForRequest = jest.fn();
    await expect(
      guardOn({ findAdminForRequest }, claims(), true).canActivate(
        context().ctx,
      ),
    ).resolves.toBe(true);
    await expect(
      guardOn({ findAdminForRequest }, claims()).canActivate(context().ctx),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      guardOn({ findAdminForRequest }, new Error('jwt expired')).canActivate(
        context('Bearer expired.token').ctx,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      guardOn(
        { findAdminForRequest },
        claims({ sub: 'recorder-admin' }),
      ).canActivate(context('Bearer signed.token').ctx),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(findAdminForRequest).not.toHaveBeenCalled();
  });
});
