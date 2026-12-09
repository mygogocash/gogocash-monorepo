import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  SEA_ADMIN_REGION,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { MongoAdminScopeAdapter } from '../scope/admin-scope.mongo.adapter';
import { SubscriptionPlanSchema } from './schemas/subscription-plan.schema';
import { SubscriptionsController } from './subscriptions.controller';

/** A request as AuthAdminGuard leaves it (jwt-auth-admin.guard.ts). */
function requestFrom(user: Record<string, unknown>) {
  return { user } as never;
}

describe('SubscriptionsController plan saves (#3960)', () => {
  const planId = '65f0c0ffee1234567890abcd';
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

  function controllerOver() {
    const service = {
      createPlan: jest.fn().mockResolvedValue({ name: 'Plus' }),
      updatePlan: jest.fn().mockResolvedValue({ name: 'Plus' }),
      deletePlan: jest.fn().mockResolvedValue({ deleted: true }),
    };
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS),
    };
    return {
      service,
      controller: new SubscriptionsController(
        service as never,
        adminScope as never,
      ),
    };
  }

  it('passes the signed-in admin to each save, so each records who saved it', async () => {
    const { service, controller } = controllerOver();

    await controller.createPlan({ name: 'Plus' } as never, signedIn);
    await controller.updatePlan(planId, { price: 890 } as never, signedIn);
    await controller.deletePlan(planId, signedIn);

    expect(service.createPlan).toHaveBeenCalledWith({ name: 'Plus' }, actor);
    expect(service.updatePlan).toHaveBeenCalledWith(
      planId,
      { price: 890 },
      actor,
    );
    expect(service.deletePlan).toHaveBeenCalledWith(planId, actor);
  });

  it('refuses a session with no admin identity before it saves a plan', async () => {
    const { service, controller } = controllerOver();
    const anonymous = requestFrom({ username: 'ops' });

    await expect(
      controller.createPlan({ name: 'Plus' } as never, anonymous),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      controller.updatePlan(planId, { price: 890 } as never, anonymous),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      controller.deletePlan(planId, anonymous),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(service.createPlan).not.toHaveBeenCalled();
    expect(service.updatePlan).not.toHaveBeenCalled();
    expect(service.deletePlan).not.toHaveBeenCalled();
  });
});

/*
 * #5633: a plan carries no market. One plan list serves every market, priced
 * in THB unless a plan names another currency. #5287 (founder, 6 Nov 2026):
 * like the membership tiers, the plans are Thailand's, so an admin whose
 * markets include Thailand creates, edits and deletes them
 * (`assertCanMutateThbList`): head office, a region that includes TH and a
 * country team that includes TH. Anyone else is refused before the service
 * is called, so nothing is read or written.
 */
describe('SubscriptionsController plan saves follow the Thailand rule (#5633, #5287)', () => {
  const planId = '65f0c0ffee1234567890abcd';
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
    'Only admins whose markets include Thailand can change the subscription plans.';

  const TH_ACCESS: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };
  const TH_VN_ACCESS: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['VN', 'TH'] },
    countrySet: ['VN', 'TH'],
  };
  const VN_ACCESS: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['VN'] },
    countrySet: ['VN'],
  };
  const REGION_ACCESS: AdminGeoAccess = {
    scope: { kind: 'region', regionIds: ['sea'] },
    countrySet: ['TH', 'VN'],
  };
  const REGION_WITHOUT_TH: AdminGeoAccess = {
    scope: { kind: 'region', regionIds: ['mekong'] },
    countrySet: ['VN', 'LA'],
  };
  /** A malformed scope: head office whose set lists some markets. */
  const HQ_WITH_MARKETS: AdminGeoAccess = {
    scope: { kind: 'hq' },
    countrySet: ['TH'],
  };
  /** A malformed scope: a Vietnam team whose set reads every market. */
  const COUNTRY_WITH_ALL: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['VN'] },
    countrySet: 'all',
  };

  function controllerOver(access?: AdminGeoAccess) {
    const service = {
      createPlan: jest.fn().mockResolvedValue({ name: 'Plus' }),
      updatePlan: jest.fn().mockResolvedValue({ name: 'Plus' }),
      deletePlan: jest.fn().mockResolvedValue({ deleted: true }),
    };
    const adminScope = access
      ? { resolveFromRequest: jest.fn().mockResolvedValue(access) }
      : undefined;
    const controller = new SubscriptionsController(
      service as never,
      adminScope as never,
    );
    return { service, adminScope, controller };
  }

  /**
   * Create, edit and delete, as the routes call them. Each is started only
   * when awaited, so a failed expectation leaves no rejection unhandled.
   */
  const saves = (controller: SubscriptionsController) => [
    () => controller.createPlan({ name: 'Plus' } as never, signedIn),
    () => controller.updatePlan(planId, { price: 890 } as never, signedIn),
    () => controller.deletePlan(planId, signedIn),
  ];

  it('a plan stores no market, so every plan is a worldwide record', () => {
    for (const path of ['market', 'markets', 'country', 'countries_iso']) {
      expect(SubscriptionPlanSchema.path(path)).toBeUndefined();
    }
  });

  it.each([
    ['a Vietnam team', VN_ACCESS],
    ['a region without TH', REGION_WITHOUT_TH],
  ])(
    '%s is refused create, edit and delete, and the service is never called',
    async (_who, access) => {
      const { service, controller } = controllerOver(access);

      for (const save of saves(controller)) {
        await expect(save()).rejects.toThrow(
          new ForbiddenException(OUTSIDE_THAILAND),
        );
      }
      expect(service.createPlan).not.toHaveBeenCalled();
      expect(service.updatePlan).not.toHaveBeenCalled();
      expect(service.deletePlan).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['head office', HQ_ACCESS],
    ['a region that includes TH', REGION_ACCESS],
    ['a Thailand team', TH_ACCESS],
    ['a team for Thailand and Vietnam', TH_VN_ACCESS],
  ])(
    '%s creates, edits and deletes a plan, with the scope read from the request',
    async (_who, access) => {
      const { service, adminScope, controller } = controllerOver(access);

      await Promise.all(saves(controller).map((save) => save()));

      expect(adminScope?.resolveFromRequest).toHaveBeenCalledWith(signedIn);
      expect(service.createPlan).toHaveBeenCalledWith({ name: 'Plus' }, actor);
      expect(service.updatePlan).toHaveBeenCalledWith(
        planId,
        { price: 890 },
        actor,
      );
      expect(service.deletePlan).toHaveBeenCalledWith(planId, actor);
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
      expect(service.createPlan).not.toHaveBeenCalled();
      expect(service.updatePlan).not.toHaveBeenCalled();
      expect(service.deletePlan).not.toHaveBeenCalled();
    }
  });

  it('a session with no admin identity is refused before its scope is read', async () => {
    const { service, adminScope, controller } = controllerOver(HQ_ACCESS);
    const anonymous = requestFrom({ username: 'ops' });

    await expect(
      controller.createPlan({ name: 'Plus' } as never, anonymous),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      controller.deletePlan(planId, anonymous),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(adminScope?.resolveFromRequest).not.toHaveBeenCalled();
    expect(service.createPlan).not.toHaveBeenCalled();
    expect(service.deletePlan).not.toHaveBeenCalled();
  });
});

/*
 * #5645: a region slug deleted or renamed while an admin's scope still names
 * it resolves to no countries. Through the real scope service, that admin is
 * refused every plan save with the out-of-scope 403 and the service is never
 * called; a region that resolves to countries saves as before.
 */
describe('SubscriptionsController plan saves by a region with no countries (#5645)', () => {
  const planId = '65f0c0ffee1234567890abcd';
  const actor = {
    id: '65f0c0ffee1234567890abce',
    label: 'ops',
    role: 'superadmin',
  };
  /** A region record that is still stored but holds no country. */
  const RETIRED = { slug: 'retired', label: 'Retired', countryCodes: [] };

  /** The real scope service over a stored `admin_regions` list. */
  function scopeService() {
    const regionModel = {
      find: jest.fn(() => ({
        sort: () => ({
          lean: () => ({
            exec: async () => [SEA_ADMIN_REGION, RETIRED],
          }),
        }),
      })),
    };
    return new AdminScopeService(
      new MongoAdminScopeAdapter(regionModel as never, {} as never),
    );
  }

  function controllerFor() {
    const service = {
      createPlan: jest.fn().mockResolvedValue({ name: 'Plus' }),
      updatePlan: jest.fn().mockResolvedValue({ name: 'Plus' }),
      deletePlan: jest.fn().mockResolvedValue({ deleted: true }),
    };
    const controller = new SubscriptionsController(
      service as never,
      scopeService(),
    );
    return { service, controller };
  }

  /** A signed-in region lead, as AuthAdminGuard leaves the request. */
  const regionLead = (regionIds: string[]) =>
    requestFrom({
      sub: actor.id,
      username: actor.label,
      role: actor.role,
      scope: { kind: 'region', regionIds },
    });

  const saves = (controller: SubscriptionsController, req: never) => [
    () => controller.createPlan({ name: 'Plus' } as never, req),
    () => controller.updatePlan(planId, { price: 890 } as never, req),
    () => controller.deletePlan(planId, req),
  ];

  it.each([
    ['an empty region', ['retired']],
    ['an unknown region slug', ['gone']],
  ])(
    '%s is refused create, edit and delete with the out-of-scope 403',
    async (_who, regionIds) => {
      const { service, controller } = controllerFor();

      for (const save of saves(controller, regionLead(regionIds))) {
        await expect(save()).rejects.toThrow(
          new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE),
        );
      }
      expect(service.createPlan).not.toHaveBeenCalled();
      expect(service.updatePlan).not.toHaveBeenCalled();
      expect(service.deletePlan).not.toHaveBeenCalled();
    },
  );

  it('a region that resolves to countries creates, edits and deletes a plan', async () => {
    const { service, controller } = controllerFor();

    for (const save of saves(controller, regionLead(['sea']))) await save();

    expect(service.createPlan).toHaveBeenCalledWith({ name: 'Plus' }, actor);
    expect(service.updatePlan).toHaveBeenCalledWith(
      planId,
      { price: 890 },
      actor,
    );
    expect(service.deletePlan).toHaveBeenCalledWith(planId, actor);
  });
});

/*
 * #5287 through the real scope service: the admin's stored scope is read
 * from the request, as AuthAdminGuard leaves it, and resolved against the
 * stored regions.
 */
describe('SubscriptionsController plan saves through the real scope service (#5287)', () => {
  const planId = '65f0c0ffee1234567890abcd';
  const actor = {
    id: '65f0c0ffee1234567890abce',
    label: 'ops',
    role: 'superadmin',
  };
  const OUTSIDE_THAILAND =
    'Only admins whose markets include Thailand can change the subscription plans.';
  const MEKONG = {
    slug: 'mekong',
    label: 'Mekong',
    countryCodes: ['VN', 'LA'],
  };

  function controllerFor() {
    const regionModel = {
      find: jest.fn(() => ({
        sort: () => ({
          lean: () => ({
            exec: async () => [SEA_ADMIN_REGION, MEKONG],
          }),
        }),
      })),
    };
    const service = {
      createPlan: jest.fn().mockResolvedValue({ name: 'Plus' }),
      updatePlan: jest.fn().mockResolvedValue({ name: 'Plus' }),
      deletePlan: jest.fn().mockResolvedValue({ deleted: true }),
    };
    const controller = new SubscriptionsController(
      service as never,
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

  const saves = (controller: SubscriptionsController, req: never) => [
    async () => controller.createPlan({ name: 'Plus' } as never, req),
    async () => controller.updatePlan(planId, { price: 890 } as never, req),
    async () => controller.deletePlan(planId, req),
  ];

  it.each([
    ['a Vietnam team', { kind: 'country', countryCodes: ['VN'] }],
    ['a region without TH', { kind: 'region', regionIds: ['mekong'] }],
  ])('%s is refused every plan save', async (_who, scope) => {
    const { service, controller } = controllerFor();

    for (const save of saves(controller, admin(scope))) {
      await expect(save()).rejects.toThrow(
        new ForbiddenException(OUTSIDE_THAILAND),
      );
    }
    expect(service.createPlan).not.toHaveBeenCalled();
    expect(service.updatePlan).not.toHaveBeenCalled();
    expect(service.deletePlan).not.toHaveBeenCalled();
  });

  it.each([
    ['head office', { kind: 'hq' }],
    ['a Thailand team', { kind: 'country', countryCodes: ['TH'] }],
  ])('%s saves every plan change', async (_who, scope) => {
    const { service, controller } = controllerFor();

    for (const save of saves(controller, admin(scope))) await save();

    expect(service.createPlan).toHaveBeenCalledWith({ name: 'Plus' }, actor);
    expect(service.updatePlan).toHaveBeenCalledWith(
      planId,
      { price: 890 },
      actor,
    );
    expect(service.deletePlan).toHaveBeenCalledWith(planId, actor);
  });
});
