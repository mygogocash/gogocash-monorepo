import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  SEA_ADMIN_REGION,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { MongoAdminScopeAdapter } from '../scope/admin-scope.mongo.adapter';
import { MembershipController } from './membership.controller';

/** A request as AuthAdminGuard leaves it (jwt-auth-admin.guard.ts). */
function requestFrom(user: Record<string, unknown>) {
  return { user } as never;
}

/** A scope service that reads every admin as `access` (head office here). */
function scopeAs(access: AdminGeoAccess = HQ_ACCESS) {
  return { resolveFromRequest: jest.fn().mockResolvedValue(access) };
}

describe('MembershipController tier delete (#4367)', () => {
  const tierId = '65f0c0ffee1234567890abcd';

  it('passes the signed-in admin, read from the request, to the delete', async () => {
    const deleteTier = jest.fn().mockResolvedValue({ deleted: true });
    const controller = new MembershipController(
      { deleteTier } as never,
      {} as never,
      scopeAs() as never,
    );

    await expect(
      controller.deleteTier(
        tierId,
        requestFrom({
          sub: '65f0c0ffee1234567890abce',
          email: 'ops@example.com',
          username: 'ops',
          role: 'superadmin',
          session_version: 1,
        }),
      ),
    ).resolves.toEqual({ deleted: true });
    expect(deleteTier).toHaveBeenCalledWith(tierId, {
      id: '65f0c0ffee1234567890abce',
      label: 'ops',
      role: 'superadmin',
    });
  });

  it('refuses a session with no admin identity before it touches the tier', async () => {
    const deleteTier = jest.fn();
    const controller = new MembershipController(
      { deleteTier } as never,
      {} as never,
      scopeAs() as never,
    );

    await expect(async () =>
      controller.deleteTier(tierId, requestFrom({ username: 'ops' })),
    ).rejects.toThrow(UnauthorizedException);
    expect(deleteTier).not.toHaveBeenCalled();
  });
});

describe('MembershipController tier create and edit (#3960)', () => {
  const tierId = '65f0c0ffee1234567890abcd';
  const signedIn = requestFrom({
    sub: '65f0c0ffee1234567890abce',
    username: 'ops',
    role: 'superadmin',
  });
  const actor = {
    id: '65f0c0ffee1234567890abce',
    label: 'ops',
    role: 'superadmin',
  };

  it('passes the signed-in admin to the create and the edit, so each records who saved it', async () => {
    const createTier = jest.fn().mockResolvedValue({ name: 'Gold' });
    const updateTier = jest.fn().mockResolvedValue({ name: 'Gold' });
    const controller = new MembershipController(
      { createTier, updateTier } as never,
      {} as never,
      scopeAs() as never,
    );

    await controller.createTier({ name: 'Gold' } as never, signedIn);
    await controller.updateTier(tierId, { price: 99 } as never, signedIn);

    expect(createTier).toHaveBeenCalledWith({ name: 'Gold' }, actor);
    expect(updateTier).toHaveBeenCalledWith(tierId, { price: 99 }, actor);
  });

  it('refuses a session with no admin identity before it saves a tier', async () => {
    const createTier = jest.fn();
    const updateTier = jest.fn();
    const controller = new MembershipController(
      { createTier, updateTier } as never,
      {} as never,
      scopeAs() as never,
    );
    const anonymous = requestFrom({ username: 'ops' });

    await expect(async () =>
      controller.createTier({ name: 'Gold' } as never, anonymous),
    ).rejects.toThrow(UnauthorizedException);
    await expect(async () =>
      controller.updateTier(tierId, { price: 99 } as never, anonymous),
    ).rejects.toThrow(UnauthorizedException);
    expect(createTier).not.toHaveBeenCalled();
    expect(updateTier).not.toHaveBeenCalled();
  });
});

/*
 * #5287 (founder, 6 Nov 2026): the tiers store no market. They are one THB
 * list for every market, so they are Thailand's, and an admin whose markets
 * include Thailand creates, edits and deletes them: head office, a region
 * that includes TH and a country team that includes TH, as the withdraw fee
 * coupons' Thailand check reads them (#4818). Anyone else is refused before
 * the service is called, so nothing is read or written. The reads and the
 * member writes keep their own rules.
 */
describe('MembershipController tier writes follow the Thailand rule (#5287)', () => {
  const tierId = '65f0c0ffee1234567890abcd';
  const signedIn = requestFrom({
    sub: '65f0c0ffee1234567890abce',
    username: 'ops',
    role: 'superadmin',
  });
  const actor = {
    id: '65f0c0ffee1234567890abce',
    label: 'ops',
    role: 'superadmin',
  };
  const OUTSIDE_THAILAND =
    'Only admins whose markets include Thailand can change the membership tiers.';

  const TH_TEAM: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };
  const TH_VN_TEAM: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['VN', 'TH'] },
    countrySet: ['VN', 'TH'],
  };
  const VN_TEAM: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['VN'] },
    countrySet: ['VN'],
  };
  const REGION_WITH_TH: AdminGeoAccess = {
    scope: { kind: 'region', regionIds: ['sea'] },
    countrySet: ['TH', 'VN'],
  };
  const REGION_WITHOUT_TH: AdminGeoAccess = {
    scope: { kind: 'region', regionIds: ['mekong'] },
    countrySet: ['VN', 'LA'],
  };
  /** Malformed scopes: their two halves disagree. */
  const HQ_WITH_MARKETS: AdminGeoAccess = {
    scope: { kind: 'hq' },
    countrySet: ['TH'],
  };
  const COUNTRY_WITH_ALL: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['VN'] },
    countrySet: 'all',
  };

  function controllerOver(access?: AdminGeoAccess) {
    const service = {
      createTier: jest.fn().mockResolvedValue({ name: 'Gold' }),
      updateTier: jest.fn().mockResolvedValue({ name: 'Gold' }),
      deleteTier: jest.fn().mockResolvedValue({ deleted: true }),
      getTiers: jest.fn().mockResolvedValue([]),
      changeTier: jest.fn().mockResolvedValue({ ok: true }),
      cancelMembership: jest.fn().mockResolvedValue({ ok: true }),
    };
    const adminScope = access ? scopeAs(access) : undefined;
    const controller = new MembershipController(
      service as never,
      {} as never,
      adminScope as never,
    );
    return { service, adminScope, controller };
  }

  /**
   * Create, edit and delete, as the routes call them. Each starts only when
   * awaited, so a failed expectation leaves no rejection unhandled.
   */
  const saves = (controller: MembershipController, req = signedIn) => [
    async () => controller.createTier({ name: 'Gold' } as never, req),
    async () => controller.updateTier(tierId, { price: 99 } as never, req),
    async () => controller.deleteTier(tierId, req),
  ];

  function expectNothingWritten(service: {
    createTier: jest.Mock;
    updateTier: jest.Mock;
    deleteTier: jest.Mock;
  }) {
    expect(service.createTier).not.toHaveBeenCalled();
    expect(service.updateTier).not.toHaveBeenCalled();
    expect(service.deleteTier).not.toHaveBeenCalled();
  }

  it.each([
    ['a Vietnam team', VN_TEAM],
    ['a region without TH', REGION_WITHOUT_TH],
  ])(
    '%s is refused create, edit and delete, and nothing is written',
    async (_who, access) => {
      const { service, controller } = controllerOver(access);

      for (const save of saves(controller)) {
        await expect(save()).rejects.toThrow(
          new ForbiddenException(OUTSIDE_THAILAND),
        );
      }
      expectNothingWritten(service);
    },
  );

  it.each([
    ['head office', HQ_ACCESS],
    ['a region that includes TH', REGION_WITH_TH],
    ['a Thailand team', TH_TEAM],
    ['a team for Thailand and Vietnam', TH_VN_TEAM],
  ])(
    '%s creates, edits and deletes a tier, with the scope read from the request',
    async (_who, access) => {
      const { service, adminScope, controller } = controllerOver(access);

      for (const save of saves(controller)) await save();

      expect(adminScope?.resolveFromRequest).toHaveBeenCalledWith(signedIn);
      expect(service.createTier).toHaveBeenCalledWith({ name: 'Gold' }, actor);
      expect(service.updateTier).toHaveBeenCalledWith(
        tierId,
        { price: 99 },
        actor,
      );
      expect(service.deleteTier).toHaveBeenCalledWith(tierId, actor);
    },
  );

  it('with no scope service, or a malformed scope, a save is refused, not run as head office', async () => {
    for (const access of [undefined, HQ_WITH_MARKETS, COUNTRY_WITH_ALL]) {
      const { service, controller } = controllerOver(access);

      for (const save of saves(controller)) {
        await expect(save()).rejects.toThrow(
          new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE),
        );
      }
      expectNothingWritten(service);
    }
  });

  it('a session with no admin identity is refused (401) before its scope is read', async () => {
    const { service, adminScope, controller } = controllerOver(HQ_ACCESS);
    const anonymous = requestFrom({ username: 'ops' });

    for (const save of saves(controller, anonymous)) {
      await expect(save()).rejects.toBeInstanceOf(UnauthorizedException);
    }
    expect(adminScope?.resolveFromRequest).not.toHaveBeenCalled();
    expectNothingWritten(service);
  });

  it('keeps the tier read and the member writes as they were for a Vietnam team', async () => {
    const { service, controller } = controllerOver(VN_TEAM);
    const userId = '65f0c0ffee1234567890abc1';

    await expect(controller.getTiers()).resolves.toEqual([]);
    await controller.changeTier(userId, { tierId } as never, signedIn);
    await controller.cancelMembership(
      userId,
      { reason: 'asked' } as never,
      signedIn,
    );

    expect(service.changeTier).toHaveBeenCalledWith(userId, tierId, VN_TEAM);
    expect(service.cancelMembership).toHaveBeenCalledWith(
      userId,
      'asked',
      VN_TEAM,
    );
  });
});

/*
 * #5287 through the real scope service: the admin's regions or countries are
 * read from the request, as AuthAdminGuard leaves it. A region that resolves
 * to no countries holds no market and gets the out-of-scope 403 (#5645).
 */
describe('MembershipController tier writes through the real scope service (#5287)', () => {
  const tierId = '65f0c0ffee1234567890abcd';
  const actor = {
    id: '65f0c0ffee1234567890abce',
    label: 'ops',
    role: 'superadmin',
  };
  const OUTSIDE_THAILAND =
    'Only admins whose markets include Thailand can change the membership tiers.';
  const MEKONG = {
    slug: 'mekong',
    label: 'Mekong',
    countryCodes: ['VN', 'LA'],
  };
  const RETIRED = { slug: 'retired', label: 'Retired', countryCodes: [] };

  function controllerFor() {
    const regionModel = {
      find: jest.fn(() => ({
        sort: () => ({
          lean: () => ({
            exec: async () => [SEA_ADMIN_REGION, MEKONG, RETIRED],
          }),
        }),
      })),
    };
    const service = {
      createTier: jest.fn().mockResolvedValue({ name: 'Gold' }),
      updateTier: jest.fn().mockResolvedValue({ name: 'Gold' }),
      deleteTier: jest.fn().mockResolvedValue({ deleted: true }),
    };
    const controller = new MembershipController(
      service as never,
      {} as never,
      new AdminScopeService(
        new MongoAdminScopeAdapter(regionModel as never, {} as never),
      ),
    );
    return { service, controller };
  }

  /** A signed-in Super Admin with this stored scope. */
  const admin = (scope: Record<string, unknown>) =>
    requestFrom({
      sub: actor.id,
      username: actor.label,
      role: actor.role,
      scope,
    });

  const saves = (controller: MembershipController, req: never) => [
    async () => controller.createTier({ name: 'Gold' } as never, req),
    async () => controller.updateTier(tierId, { price: 99 } as never, req),
    async () => controller.deleteTier(tierId, req),
  ];

  it.each([
    [
      'a Vietnam team',
      { kind: 'country', countryCodes: ['VN'] },
      OUTSIDE_THAILAND,
    ],
    [
      'a region without TH',
      { kind: 'region', regionIds: ['mekong'] },
      OUTSIDE_THAILAND,
    ],
    [
      'an empty region',
      { kind: 'region', regionIds: ['retired'] },
      ADMIN_GEO_OUT_OF_SCOPE,
    ],
  ])('%s is refused every tier write', async (_who, scope, words) => {
    const { service, controller } = controllerFor();

    for (const save of saves(controller, admin(scope))) {
      await expect(save()).rejects.toThrow(new ForbiddenException(words));
    }
    expect(service.createTier).not.toHaveBeenCalled();
    expect(service.updateTier).not.toHaveBeenCalled();
    expect(service.deleteTier).not.toHaveBeenCalled();
  });

  it.each([
    ['head office', { kind: 'hq' }],
    ['the region that includes TH', { kind: 'region', regionIds: ['sea'] }],
    ['a Thailand team', { kind: 'country', countryCodes: ['TH'] }],
  ])('%s writes every tier change', async (_who, scope) => {
    const { service, controller } = controllerFor();

    for (const save of saves(controller, admin(scope))) await save();

    expect(service.createTier).toHaveBeenCalledWith({ name: 'Gold' }, actor);
    expect(service.updateTier).toHaveBeenCalledWith(
      tierId,
      { price: 99 },
      actor,
    );
    expect(service.deleteTier).toHaveBeenCalledWith(tierId, actor);
  });
});
