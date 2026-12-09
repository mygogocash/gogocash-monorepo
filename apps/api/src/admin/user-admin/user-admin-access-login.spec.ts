import { ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

import { UserAdminService } from './user-admin-service';
import type { AdminAccountsPort } from './admin-accounts.port';
import type { AdminActivityService } from '../activity/admin-activity.service';

describe('UserAdminService.loginByAccessEmail', () => {
  const originalSecret = process.env.JWT_ADMIN_SECRET;

  beforeEach(() => {
    process.env.JWT_ADMIN_SECRET = 'test-admin-jwt-secret-32-chars-min';
  });

  afterEach(() => {
    if (originalSecret === undefined) delete process.env.JWT_ADMIN_SECRET;
    else process.env.JWT_ADMIN_SECRET = originalSecret;
  });

  it('throws 403 ADMIN_ACCESS_NOT_WHITELISTED and never creates an account when email is absent', async () => {
    const createAdmin = jest.fn();
    const accounts = {
      findAdminsByEmailIgnoreCase: jest.fn().mockResolvedValue([]),
      findAdminByEmail: jest.fn().mockResolvedValue(null),
      createAdmin,
    } as unknown as AdminAccountsPort;
    const service = new UserAdminService(
      accounts,
      new JwtService(),
      {} as AdminActivityService,
    );

    let thrown: unknown;
    try {
      await service.loginByAccessEmail('Unlisted@GoGoCash.co');
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ForbiddenException);
    expect((thrown as ForbiddenException).getResponse()).toMatchObject({
      code: 'ADMIN_ACCESS_NOT_WHITELISTED',
    });
    expect(accounts.findAdminsByEmailIgnoreCase).toHaveBeenCalledWith(
      'unlisted@gogocash.co',
    );
    expect(createAdmin).not.toHaveBeenCalled();
  });

  it('fails closed on ambiguous case-variant accounts', async () => {
    const accounts = {
      findAdminsByEmailIgnoreCase: jest.fn().mockResolvedValue([
        {
          _id: '507f1f77bcf86cd799439011',
          email: 'Ops@GoGoCash.co',
          role: 'viewer',
        },
        {
          _id: '507f1f77bcf86cd799439012',
          email: 'ops@gogocash.co',
          role: 'superadmin',
        },
      ]),
    } as unknown as AdminAccountsPort;
    const service = new UserAdminService(
      accounts,
      new JwtService(),
      {} as AdminActivityService,
    );

    let thrown: unknown;
    try {
      await service.loginByAccessEmail('ops@gogocash.co');
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ForbiddenException);
    expect((thrown as ForbiddenException).getResponse()).toMatchObject({
      code: 'ADMIN_ACCESS_NOT_WHITELISTED',
    });
  });

  it('matches mixed-case stored emails and signs a web admin session JWT without leaking password', async () => {
    const jwtService = new JwtService();
    const accounts = {
      findAdminsByEmailIgnoreCase: jest.fn().mockResolvedValue([
        {
          _id: '507f1f77bcf86cd799439011',
          email: 'Fronk.Kunanon@GoGoCash.co',
          username: 'fronk.kunanon',
          password: '$2b$10$hiddenhashshouldneverleak',
          role: 'superadmin',
          session_version: 2,
          scope: { kind: 'hq', regionIds: [], countryCodes: [] },
        },
      ]),
    } as unknown as AdminAccountsPort;
    const service = new UserAdminService(
      accounts,
      jwtService,
      {} as AdminActivityService,
    );

    const result = await service.loginByAccessEmail(
      ' Fronk.Kunanon@GoGoCash.CO ',
    );

    expect(result).toMatchObject({
      _id: '507f1f77bcf86cd799439011',
      email: 'Fronk.Kunanon@GoGoCash.co',
      username: 'fronk.kunanon',
      role: 'superadmin',
      countrySet: 'all',
    });
    expect((result as Record<string, unknown>).password).toBeUndefined();
    const decoded = jwtService.verify(result.token, {
      secret: process.env.JWT_ADMIN_SECRET,
    }) as Record<string, unknown>;
    expect(decoded).toMatchObject({
      sub: '507f1f77bcf86cd799439011',
      typ: 'admin_access',
      session_channel: 'web',
      email: 'Fronk.Kunanon@GoGoCash.co',
      role: 'superadmin',
      session_version: 2,
    });
  });
});
