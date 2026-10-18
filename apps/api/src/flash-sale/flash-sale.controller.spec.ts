import 'reflect-metadata';
import { UnauthorizedException } from '@nestjs/common';

import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import type { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { RATE_LIMIT_KEY } from 'src/auth/rate-limit.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';

import { FlashSaleAdminController } from './flash-sale-admin.controller';
import type { FlashSaleAdminService } from './flash-sale-admin.service';
import { FlashSaleController } from './flash-sale.controller';
import type { FlashSaleService } from './flash-sale.service';
import type { FlashSaleCampaignDto } from './dto/flash-sale-campaign.dto';

const GUARDS_METADATA = '__guards__';
const PATH_METADATA = 'path';
const METHOD_METADATA = 'method';
// Nest's RequestMethod enum.
const GET = 0;
const POST = 1;
const PUT = 2;
const DELETE = 3;

function handlerOf(prototype: object, method: string): object {
  return (prototype as Record<string, unknown>)[method] as object;
}

function guardsOf(target: object): unknown[] {
  return (Reflect.getMetadata(GUARDS_METADATA, target) as unknown[]) ?? [];
}

function routeOf(prototype: object, method: string) {
  const handler = handlerOf(prototype, method);
  return {
    path: Reflect.getMetadata(PATH_METADATA, handler) as string,
    method: Reflect.getMetadata(METHOD_METADATA, handler) as number,
  };
}

describe('FlashSaleController (public) wiring', () => {
  const proto = FlashSaleController.prototype;

  it('serves GET /flash-sale/current', () => {
    expect(Reflect.getMetadata(PATH_METADATA, FlashSaleController)).toBe(
      'flash-sale',
    );
    expect(routeOf(proto, 'current')).toEqual({ path: 'current', method: GET });
  });

  it('is public: no admin or member auth guard anywhere', () => {
    const guards = [
      ...guardsOf(FlashSaleController),
      ...guardsOf(handlerOf(proto, 'current')),
    ];
    expect(guards).not.toContain(AuthAdminGuard);
    expect(guards).not.toContain(RolesGuard);
  });

  it('is rate-limited at 60 requests per minute', () => {
    expect(guardsOf(handlerOf(proto, 'current'))).toContain(RateLimitGuard);
    expect(
      Reflect.getMetadata(RATE_LIMIT_KEY, handlerOf(proto, 'current')),
    ).toEqual({ windowMs: 60_000, max: 60 });
  });

  it('passes only the country to the service', async () => {
    const getCurrent = jest.fn().mockResolvedValue({ status: 'none' });
    const controller = new FlashSaleController({
      getCurrent,
    } as unknown as FlashSaleService);

    await controller.current({ country: 'VN' });

    expect(getCurrent).toHaveBeenCalledWith('VN');
  });
});

describe('FlashSaleAdminController wiring', () => {
  const proto = FlashSaleAdminController.prototype;

  it('is mounted at admin/flash-sales behind admin auth and roles', () => {
    expect(Reflect.getMetadata(PATH_METADATA, FlashSaleAdminController)).toBe(
      'admin/flash-sales',
    );
    expect(guardsOf(FlashSaleAdminController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
  });

  it.each([
    ['list', '/', GET, ['viewer'], ['banner:view']],
    ['create', '/', POST, ['support'], ['banner:manage']],
    ['update', ':id', PUT, ['support'], ['banner:manage']],
    ['remove', ':id', DELETE, ['support'], ['banner:manage']],
  ])(
    '%s is %s (%s) for %j with %j',
    (method, path, verb, roles, permissions) => {
      expect(routeOf(proto, method)).toEqual({ path, method: verb });
      expect(Reflect.getMetadata(ROLES_KEY, handlerOf(proto, method))).toEqual(
        roles,
      );
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, handlerOf(proto, method)),
      ).toEqual(permissions);
    },
  );

  describe('delegation', () => {
    const service = {
      list: jest.fn().mockResolvedValue({ campaigns: [] }),
      create: jest.fn().mockResolvedValue({ id: 'c1' }),
      update: jest.fn().mockResolvedValue({ id: 'c1' }),
      remove: jest.fn().mockResolvedValue({ id: 'c1', deleted: true }),
    };
    const regionAccess = {
      scope: { kind: 'region' as const, regionIds: ['sea'] },
      countrySet: ['VN'],
    };
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(regionAccess),
    };
    const req = {
      user: { sub: 'admin-1', username: 'ops@gogocash.co', role: 'support' },
    };
    const dto = { market: 'VN' } as FlashSaleCampaignDto;

    beforeEach(() => jest.clearAllMocks());

    function controller(withScope = true) {
      return new FlashSaleAdminController(
        service as unknown as FlashSaleAdminService,
        withScope ? (adminScope as unknown as AdminScopeService) : undefined,
      );
    }

    it('lists with the resolved geo access', async () => {
      await controller().list({ market: 'VN' }, req as never);
      expect(service.list).toHaveBeenCalledWith('VN', regionAccess);
    });

    it('writes with the token actor and resolved access', async () => {
      await controller().create(dto, req as never);
      expect(service.create).toHaveBeenCalledWith(
        dto,
        { id: 'admin-1', label: 'ops@gogocash.co', role: 'support' },
        regionAccess,
      );
      await controller().update('c1', dto, req as never);
      expect(service.update).toHaveBeenCalledWith(
        'c1',
        dto,
        expect.objectContaining({ id: 'admin-1' }),
        regionAccess,
      );
      await controller().remove('c1', req as never);
      expect(service.remove).toHaveBeenCalledWith(
        'c1',
        expect.objectContaining({ id: 'admin-1' }),
        regionAccess,
      );
    });

    it('falls back to HQ access only when the scope service is absent', async () => {
      await controller(false).list({}, req as never);
      expect(service.list).toHaveBeenCalledWith(undefined, HQ_ACCESS);
    });

    it('refuses a write from a token with no stable subject', async () => {
      await expect(
        controller().create(dto, { user: {} } as never),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(service.create).not.toHaveBeenCalled();
    });
  });
});
