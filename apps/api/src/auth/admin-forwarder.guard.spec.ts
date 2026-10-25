import { ExecutionContext, ForbiddenException, Logger } from '@nestjs/common';

import { AdminForwarderGuard } from './admin-forwarder.guard';

/**
 * Security decision 05 (2026-10-25). The four pre-auth admin routes answer only
 * the admin server, which proves itself with x-admin-forwarder. The secret is
 * 's' unless a case says otherwise.
 */
describe('AdminForwarderGuard', () => {
  const KEYS = [
    'ADMIN_FORWARDER_SECRET',
    'NODE_ENV',
    'RAILWAY_ENVIRONMENT',
    'RAILWAY_ENVIRONMENT_NAME',
    'RAILWAY_SERVICE_NAME',
    'RAILWAY_PROJECT_ID',
  ] as const;
  const ORIGINAL = Object.fromEntries(
    KEYS.map((key) => [key, process.env[key]]),
  );

  beforeEach(() => {
    for (const key of KEYS) delete process.env[key];
    process.env.ADMIN_FORWARDER_SECRET = 's';
    process.env.NODE_ENV = 'test';
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (ORIGINAL[key] === undefined) delete process.env[key];
      else process.env[key] = ORIGINAL[key];
    }
    jest.restoreAllMocks();
  });

  const ctx = (
    headers: Record<string, string | string[]> = {},
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({
          method: 'POST',
          route: { path: '/admin/login' },
          headers,
        }),
      }),
    }) as unknown as ExecutionContext;

  const refusalOf = (run: () => unknown): ForbiddenException => {
    try {
      run();
    } catch (error) {
      return error as ForbiddenException;
    }
    throw new Error('expected the guard to refuse the request');
  };

  it.each([
    ['the exact secret', 's'],
    ['a padded secret', ' s '],
    ['a repeated header whose first value matches', ['s', 'x']],
  ])('given %s > then allows the request', (_label, header) => {
    expect(
      new AdminForwarderGuard().canActivate(
        ctx({ 'x-admin-forwarder': header }),
      ),
    ).toBe(true);
  });

  it('given no forwarder header > then refuses with ADMIN_FORWARDER_REQUIRED and logs nothing', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');

    const refusal = refusalOf(() =>
      new AdminForwarderGuard().canActivate(ctx()),
    );

    expect(refusal).toBeInstanceOf(ForbiddenException);
    expect(refusal.getResponse()).toEqual(
      expect.objectContaining({ code: 'ADMIN_FORWARDER_REQUIRED' }),
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('given a wrong forwarder header > then refuses and logs one warning that carries no value', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);

    const refusal = refusalOf(() =>
      new AdminForwarderGuard().canActivate(
        ctx({ 'x-admin-forwarder': 'guess' }),
      ),
    );

    expect(refusal.getStatus()).toBe(403);
    expect(refusal.getResponse()).toEqual(
      expect.objectContaining({ code: 'ADMIN_FORWARDER_REQUIRED' }),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls.flat().map(String);
    expect(logged).not.toContain('s');
    expect(logged.some((line) => line.includes('guess'))).toBe(false);
  });

  it.each([
    ['unset', undefined],
    ['blank', '   '],
  ])(
    'given the secret is %s in production > then refuses and logs an error',
    (_label, secret) => {
      process.env.NODE_ENV = 'production';
      if (secret === undefined) delete process.env.ADMIN_FORWARDER_SECRET;
      else process.env.ADMIN_FORWARDER_SECRET = secret;
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);

      const refusal = refusalOf(() =>
        new AdminForwarderGuard().canActivate(ctx()),
      );

      expect(refusal.getStatus()).toBe(403);
      expect(error).toHaveBeenCalledTimes(1);
    },
  );

  it('given the secret is unset in development on Railway > then refuses', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.ADMIN_FORWARDER_SECRET;
    process.env.RAILWAY_SERVICE_NAME = 'gogocash-api';

    expect(() => new AdminForwarderGuard().canActivate(ctx())).toThrow(
      ForbiddenException,
    );
  });

  it('given the secret is unset in test with no Railway marker > then allows the request', () => {
    delete process.env.ADMIN_FORWARDER_SECRET;

    expect(new AdminForwarderGuard().canActivate(ctx())).toBe(true);
  });
});
