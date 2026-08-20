import { NotFoundException, UnauthorizedException } from '@nestjs/common';

import { AdminSessionController } from './admin-session.controller';
import {
  ADMIN_NATIVE_SESSION_GENERATION_FLAG,
  ADMIN_NATIVE_SESSION_FLAG,
  adminNativeSessionGeneration,
  isAdminNativeSessionEnabled,
  ADMIN_NATIVE_WRITES_FLAG,
  isAdminNativeWritesEnabled,
} from './admin-native-session';
import { ADMIN_ACCESS_TTL } from './admin-session.service';

describe('isAdminNativeSessionEnabled', () => {
  it('enables only on the exact string "true"', () => {
    expect(
      isAdminNativeSessionEnabled({
        [ADMIN_NATIVE_SESSION_FLAG]: 'true',
        [ADMIN_NATIVE_SESSION_GENERATION_FLAG]: 'preview-2026-08-09.1',
      }),
    ).toBe(true);
  });

  it('requires a bounded signed deployment generation', () => {
    expect(
      isAdminNativeSessionEnabled({ [ADMIN_NATIVE_SESSION_FLAG]: 'true' }),
    ).toBe(false);
    expect(
      adminNativeSessionGeneration({
        [ADMIN_NATIVE_SESSION_GENERATION_FLAG]: ' bad generation ',
      }),
    ).toBeNull();
  });

  it('fails closed on anything else', () => {
    for (const value of [
      'TRUE',
      'True',
      '1',
      'yes',
      'on',
      '',
      ' true',
      'true ',
    ]) {
      expect(
        isAdminNativeSessionEnabled({ [ADMIN_NATIVE_SESSION_FLAG]: value }),
      ).toBe(false);
    }
    expect(isAdminNativeSessionEnabled({})).toBe(false);
  });
});

describe('AdminSessionController.nativeRefresh', () => {
  const original = process.env[ADMIN_NATIVE_SESSION_FLAG];
  const originalGeneration = process.env[ADMIN_NATIVE_SESSION_GENERATION_FLAG];

  beforeEach(() => {
    process.env[ADMIN_NATIVE_SESSION_GENERATION_FLAG] = 'test-generation-1';
  });

  afterEach(() => {
    if (original === undefined) delete process.env[ADMIN_NATIVE_SESSION_FLAG];
    else process.env[ADMIN_NATIVE_SESSION_FLAG] = original;
    if (originalGeneration === undefined)
      delete process.env[ADMIN_NATIVE_SESSION_GENERATION_FLAG];
    else process.env[ADMIN_NATIVE_SESSION_GENERATION_FLAG] = originalGeneration;
  });

  function makeController(refresh = jest.fn(), login = jest.fn()) {
    const sessions = { refresh } as unknown as ConstructorParameters<
      typeof AdminSessionController
    >[0];
    const userAdmins = { login } as unknown as ConstructorParameters<
      typeof AdminSessionController
    >[1];
    return {
      controller: new AdminSessionController(sessions, userAdmins),
      refresh,
      login,
    };
  }

  it('404s when disabled, without touching the session service', async () => {
    delete process.env[ADMIN_NATIVE_SESSION_FLAG];
    const { controller, refresh } = makeController();

    await expect(
      controller.nativeRefresh({ refreshToken: 'anything' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    // 404 not 403: a disabled route must not advertise that it exists.
    expect(refresh).not.toHaveBeenCalled();
  });

  it('stays disabled for near-miss flag values', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'TRUE';
    const { controller, refresh } = makeController();

    await expect(
      controller.nativeRefresh({ refreshToken: 'anything' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('returns the rotated refresh token in the body when enabled', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'true';
    const refresh = jest.fn().mockResolvedValue({
      accessToken: 'access-1',
      refreshToken: 'refresh-2',
      refreshTtlSeconds: 604800,
    });
    const { controller } = makeController(refresh);

    await expect(
      controller.nativeRefresh({ refreshToken: 'refresh-1' }),
    ).resolves.toEqual({
      token: 'access-1',
      refresh_token: 'refresh-2',
      expires_in: ADMIN_ACCESS_TTL,
      refresh_expires_in: 604800,
      // Re-reported on every refresh, so revoking the write flag takes effect
      // within one access-token lifetime rather than at the next sign-in.
      writes_enabled: false,
    });
    expect(refresh).toHaveBeenCalledWith('refresh-1', 'native');
  });

  it('reuses the shared refresh path, so rotation and revocation are identical', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'true';
    const refresh = jest
      .fn()
      .mockRejectedValue(new UnauthorizedException('nope'));
    const { controller } = makeController(refresh);

    // A rejected credential surfaces exactly as it does on the cookie route:
    // the service decides, this endpoint does not soften it.
    await expect(
      controller.nativeRefresh({ refreshToken: 'spent' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('never sets a cookie — native clients own their own storage', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'true';
    const refresh = jest.fn().mockResolvedValue({
      accessToken: 'a',
      refreshToken: 'b',
      refreshTtlSeconds: 1,
    });
    const { controller } = makeController(refresh);

    // The handler takes no Response object at all, so it structurally cannot
    // emit Set-Cookie. Asserted via arity to keep that a deliberate property.
    expect(controller.nativeRefresh.length).toBe(1);
    await controller.nativeRefresh({ refreshToken: 'x' });
  });
});

describe('AdminSessionController.nativeLogout', () => {
  const original = process.env[ADMIN_NATIVE_SESSION_FLAG];

  afterEach(() => {
    if (original === undefined) delete process.env[ADMIN_NATIVE_SESSION_FLAG];
    else process.env[ADMIN_NATIVE_SESSION_FLAG] = original;
  });

  it('still revokes while native login and refresh are disabled', async () => {
    delete process.env[ADMIN_NATIVE_SESSION_FLAG];
    const revoke = jest.fn().mockResolvedValue(undefined);
    const controller = new AdminSessionController(
      { revoke } as never,
      {} as never,
    );

    await expect(
      controller.nativeLogout({ refreshToken: 'refresh-1' }),
    ).resolves.toEqual({ ok: true });
    expect(revoke).toHaveBeenCalledWith('refresh-1', 'native');
  });

  it('revokes the presented native chain before reporting success', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'true';
    const revoke = jest.fn().mockResolvedValue(undefined);
    const controller = new AdminSessionController(
      { revoke } as never,
      {} as never,
    );

    await expect(
      controller.nativeLogout({ refreshToken: 'refresh-1' }),
    ).resolves.toEqual({ ok: true });
    expect(revoke).toHaveBeenCalledWith('refresh-1', 'native');
  });
});

describe('AdminSessionController.nativeLogin', () => {
  const original = process.env[ADMIN_NATIVE_SESSION_FLAG];
  const originalGeneration = process.env[ADMIN_NATIVE_SESSION_GENERATION_FLAG];

  beforeEach(() => {
    process.env[ADMIN_NATIVE_SESSION_GENERATION_FLAG] = 'test-generation-1';
  });

  afterEach(() => {
    if (original === undefined) delete process.env[ADMIN_NATIVE_SESSION_FLAG];
    else process.env[ADMIN_NATIVE_SESSION_FLAG] = original;
    if (originalGeneration === undefined)
      delete process.env[ADMIN_NATIVE_SESSION_GENERATION_FLAG];
    else process.env[ADMIN_NATIVE_SESSION_GENERATION_FLAG] = originalGeneration;
  });

  const adminRow = {
    _id: 'admin-1',
    email: 'ops@gogocash.co',
    username: 'ops',
    role: 'support',
    session_version: 3,
  };

  function makeLoginController(startSession = jest.fn()) {
    const login = jest.fn().mockResolvedValue({
      ...adminRow,
      // UserAdminService.login returns a 7d/30d bearer in its body. The native
      // route must NOT hand this to the client.
      token: 'seven-day-token',
    });
    const sessions = { startSession } as unknown as ConstructorParameters<
      typeof AdminSessionController
    >[0];
    const userAdmins = { login } as unknown as ConstructorParameters<
      typeof AdminSessionController
    >[1];
    return {
      controller: new AdminSessionController(sessions, userAdmins),
      login,
      startSession,
    };
  }

  it('404s when disabled, without validating credentials', async () => {
    delete process.env[ADMIN_NATIVE_SESSION_FLAG];
    const { controller, login } = makeLoginController();

    await expect(
      controller.nativeLogin({ email: 'ops@gogocash.co', password: 'pw' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(login).not.toHaveBeenCalled();
  });

  it('returns the 15-minute access token, never login()’s 7-day one', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'true';
    const startSession = jest.fn().mockResolvedValue({
      accessToken: 'fifteen-minute-token',
      refreshToken: 'refresh-1',
      refreshTtlSeconds: 604800,
    });
    const { controller } = makeLoginController(startSession);

    const result = await controller.nativeLogin({
      email: 'ops@gogocash.co',
      password: 'pw',
    });

    expect(result.token).toBe('fifteen-minute-token');
    expect(result.token).not.toBe('seven-day-token');
    expect(result.expires_in).toBe(ADMIN_ACCESS_TTL);
    expect(ADMIN_ACCESS_TTL).toBe(15 * 60);
  });

  it('returns the refresh token in the body for secure storage', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'true';
    const { controller } = makeLoginController(
      jest.fn().mockResolvedValue({
        accessToken: 'a',
        refreshToken: 'refresh-1',
        refreshTtlSeconds: 604800,
      }),
    );

    const result = await controller.nativeLogin({
      email: 'ops@gogocash.co',
      password: 'pw',
    });
    expect(result.refresh_token).toBe('refresh-1');
    expect(result.refresh_expires_in).toBe(604800);
  });

  it('never mints a 30-day refresh window on native', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'true';
    const startSession = jest.fn().mockResolvedValue({
      accessToken: 'a',
      refreshToken: 'b',
      refreshTtlSeconds: 604800,
    });
    const { controller } = makeLoginController(startSession);

    await controller.nativeLogin({
      email: 'ops@gogocash.co',
      password: 'pw',
    });

    // A phone is lost far more often than a desk browser: rememberMe is absent
    // from AdminNativeLoginDto, so this must always be false.
    expect(startSession).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'admin-1' }),
      { rememberMe: false, channel: 'native' },
    );
  });

  it('returns only identity fields, not the whole admin row', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'true';
    const { controller } = makeLoginController(
      jest.fn().mockResolvedValue({
        accessToken: 'a',
        refreshToken: 'b',
        refreshTtlSeconds: 1,
      }),
    );

    const result = await controller.nativeLogin({
      email: 'ops@gogocash.co',
      password: 'pw',
    });
    expect(result.admin).toEqual({
      _id: 'admin-1',
      email: 'ops@gogocash.co',
      username: 'ops',
      role: 'support',
      scope: { kind: 'hq' },
      countrySet: 'all',
    });
    expect(result.admin).not.toHaveProperty('session_version');
    expect(result.admin).not.toHaveProperty('password');
  });

  it('forwards login() geo scope instead of defaulting a country lead to HQ', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'true';
    const login = jest.fn().mockResolvedValue({
      ...adminRow,
      token: 'seven-day-token',
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    });
    const sessions = {
      startSession: jest.fn().mockResolvedValue({
        accessToken: 'a',
        refreshToken: 'b',
        refreshTtlSeconds: 1,
      }),
    } as unknown as ConstructorParameters<typeof AdminSessionController>[0];
    const userAdmins = { login } as unknown as ConstructorParameters<
      typeof AdminSessionController
    >[1];
    const controller = new AdminSessionController(sessions, userAdmins);

    const result = await controller.nativeLogin({
      email: 'th@gogocash.co',
      password: 'pw',
    });
    expect(result.admin).toMatchObject({
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    });
  });

  it('never sets a cookie — no @Res(), so Set-Cookie is impossible', () => {
    // Arity is the assertion: a handler that takes no Response object cannot
    // emit Set-Cookie, so RN's ambient cookie jar has nothing to capture.
    const { controller } = makeLoginController();
    expect(controller.nativeLogin.length).toBe(1);
  });

  it('propagates a credential rejection unchanged', async () => {
    process.env[ADMIN_NATIVE_SESSION_FLAG] = 'true';
    const sessions = {} as unknown as ConstructorParameters<
      typeof AdminSessionController
    >[0];
    const userAdmins = {
      login: jest.fn().mockRejectedValue(new UnauthorizedException('bad')),
    } as unknown as ConstructorParameters<typeof AdminSessionController>[1];
    const controller = new AdminSessionController(sessions, userAdmins);

    await expect(
      controller.nativeLogin({ email: 'ops@gogocash.co', password: 'wrong' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });
});

describe('isAdminNativeWritesEnabled', () => {
  const FLAG = ADMIN_NATIVE_WRITES_FLAG;

  it('is OFF by default', () => {
    // A native client that never hears an explicit yes does not write. This is
    // what lets sign-in be enabled for review without exposing wallet credits.
    expect(isAdminNativeWritesEnabled({})).toBe(false);
  });

  it('enables only on the exact string "true"', () => {
    expect(isAdminNativeWritesEnabled({ [FLAG]: 'true' })).toBe(true);
    // jest's expect takes ONE argument — the per-case label goes in the
    // asserted value instead.
    const accepted = ['TRUE', 'True', '1', 'yes', 'false', ''].filter((value) =>
      isAdminNativeWritesEnabled({ [FLAG]: value }),
    );
    expect(accepted).toEqual([]);
  });

  it('is INDEPENDENT of the session flag', () => {
    // The two switches answer different questions: may they sign in, and may
    // they write. Collapsing them is the all-or-nothing this exists to remove.
    expect(
      isAdminNativeWritesEnabled({ ADMIN_NATIVE_SESSION_ENABLED: 'true' }),
    ).toBe(false);
    expect(
      isAdminNativeSessionEnabled({ [FLAG]: 'true' } as NodeJS.ProcessEnv),
    ).toBe(false);
  });
});
