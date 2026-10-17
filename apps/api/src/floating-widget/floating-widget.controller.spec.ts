import 'reflect-metadata';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { RATE_LIMIT_KEY } from 'src/auth/rate-limit.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import { FloatingWidgetAdminController } from './floating-widget-admin.controller';
import { FloatingWidgetController } from './floating-widget.controller';
import type { FloatingWidgetService } from './floating-widget.service';

const GUARDS_METADATA = '__guards__';
const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';

type Handler = object;

function handler(prototype: object, method: string): Handler {
  return (prototype as Record<string, unknown>)[method] as Handler;
}

function guardsOf(target: object): unknown[] {
  return (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[]) ?? [];
}

function meta<T>(key: string, target: object): T | undefined {
  return Reflect.getMetadata(key, target) as T | undefined;
}

describe('FloatingWidgetController (public)', () => {
  const proto = FloatingWidgetController.prototype;

  it('is mounted at GET /floating-widget', () => {
    expect(meta(PATH_METADATA, FloatingWidgetController)).toBe(
      'floating-widget',
    );
    expect(meta(PATH_METADATA, handler(proto, 'getActive'))).toBe('/');
    // RequestMethod.GET === 0
    expect(meta(METHOD_METADATA, handler(proto, 'getActive'))).toBe(0);
  });

  it('is rate-limited and carries no admin guard (anonymous Home traffic must reach it)', () => {
    expect(guardsOf(handler(proto, 'getActive'))).toEqual([RateLimitGuard]);
    expect(guardsOf(FloatingWidgetController)).toEqual([]);
    expect(meta(RATE_LIMIT_KEY, handler(proto, 'getActive'))).toEqual({
      windowMs: 60_000,
      max: 60,
    });
  });

  it('passes only the allow-listed country through to the service', async () => {
    const getActive = jest.fn().mockResolvedValue({ widget: null });
    const controller = new FloatingWidgetController({
      getActive,
    } as unknown as FloatingWidgetService);
    await expect(controller.getActive({ country: 'VN' })).resolves.toEqual({
      widget: null,
    });
    expect(getActive).toHaveBeenCalledWith('VN');
  });
});

describe('FloatingWidgetAdminController', () => {
  const proto = FloatingWidgetAdminController.prototype;

  it('is mounted at admin/floating-widget behind admin auth and roles', () => {
    expect(meta(PATH_METADATA, FloatingWidgetAdminController)).toBe(
      'admin/floating-widget',
    );
    expect(guardsOf(FloatingWidgetAdminController)).toEqual([
      AuthAdminGuard,
      RolesGuard,
    ]);
  });

  it('routes GET/PUT :market and POST media', () => {
    expect(meta(PATH_METADATA, handler(proto, 'getSet'))).toBe(':market');
    expect(meta(METHOD_METADATA, handler(proto, 'getSet'))).toBe(0);
    expect(meta(PATH_METADATA, handler(proto, 'replaceSet'))).toBe(':market');
    // RequestMethod.PUT === 2
    expect(meta(METHOD_METADATA, handler(proto, 'replaceSet'))).toBe(2);
    expect(meta(PATH_METADATA, handler(proto, 'uploadMedia'))).toBe('media');
    // RequestMethod.POST === 1
    expect(meta(METHOD_METADATA, handler(proto, 'uploadMedia'))).toBe(1);
  });

  it('declares banner:view for reads and banner:manage (support+) for writes', () => {
    expect(meta(ROLES_KEY, handler(proto, 'getSet'))).toEqual(['viewer']);
    expect(meta(PERMISSIONS_KEY, handler(proto, 'getSet'))).toEqual([
      'banner:view',
    ]);
    for (const method of ['replaceSet', 'uploadMedia']) {
      expect(meta(ROLES_KEY, handler(proto, method))).toEqual(['support']);
      expect(meta(PERMISSIONS_KEY, handler(proto, method))).toEqual([
        'banner:manage',
      ]);
    }
  });

  it('resolves geo access and the audit actor from the request, never the body', async () => {
    const replaceSet = jest
      .fn()
      .mockResolvedValue({ market: 'VN', widgets: [] });
    const resolveFromRequest = jest
      .fn()
      .mockResolvedValue({ scope: { kind: 'hq' }, countrySet: 'all' });
    const controller = new FloatingWidgetAdminController(
      { replaceSet } as unknown as FloatingWidgetService,
      { resolveFromRequest } as never,
    );
    const req = { user: { sub: 'admin-1', username: 'ops' } } as never;

    await controller.replaceSet('VN', { widgets: [] }, req);

    expect(resolveFromRequest).toHaveBeenCalledWith(req);
    expect(replaceSet).toHaveBeenCalledWith(
      'VN',
      { widgets: [] },
      { id: 'admin-1', label: 'ops' },
      { scope: { kind: 'hq' }, countrySet: 'all' },
    );
  });

  it('refuses a write from a session with no admin identity', async () => {
    const replaceSet = jest.fn();
    const controller = new FloatingWidgetAdminController(
      { replaceSet } as unknown as FloatingWidgetService,
      { resolveFromRequest: jest.fn() } as never,
    );
    await expect(
      controller.replaceSet('VN', { widgets: [] }, { user: {} } as never),
    ).rejects.toThrow(/identity/);
    expect(replaceSet).not.toHaveBeenCalled();
  });
});
