import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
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
 * #5633: a plan carries no market. One plan list serves every market, so
 * every plan is a worldwide record, and its create, edit and delete follow
 * the rule for worldwide records (#5287, `assertCanMutateGlobal`): head
 * office and a region, never a country team. Refused before the service is
 * called, so nothing is read or written.
 */
describe('SubscriptionsController plan saves are for head office and a region only (#5633)', () => {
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
  const COUNTRY_TEAM_REFUSAL =
    'Country teams cannot change worldwide subscription plans.';

  const TH_ACCESS: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };
  const VN_ACCESS: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['VN'] },
    countrySet: ['VN'],
  };
  const REGION_ACCESS: AdminGeoAccess = {
    scope: { kind: 'region', regionIds: ['sea'] },
    countrySet: ['TH', 'VN'],
  };
  /** A malformed scope: head office whose set lists some markets. */
  const HQ_WITH_MARKETS: AdminGeoAccess = {
    scope: { kind: 'hq' },
    countrySet: ['TH'],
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
    ['a Thailand team', TH_ACCESS],
    ['a Vietnam team', VN_ACCESS],
  ])(
    '%s is refused create, edit and delete, and the service is never called',
    async (_who, access) => {
      const { service, controller } = controllerOver(access);

      for (const save of saves(controller)) {
        await expect(save()).rejects.toThrow(
          new ForbiddenException(COUNTRY_TEAM_REFUSAL),
        );
      }
      expect(service.createPlan).not.toHaveBeenCalled();
      expect(service.updatePlan).not.toHaveBeenCalled();
      expect(service.deletePlan).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['head office', HQ_ACCESS],
    ['a region', REGION_ACCESS],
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
    for (const access of [undefined, HQ_WITH_MARKETS]) {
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
