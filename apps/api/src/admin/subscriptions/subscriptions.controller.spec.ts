import { UnauthorizedException } from '@nestjs/common';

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
    return {
      service,
      controller: new SubscriptionsController(service as never),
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

  it('refuses a session with no admin identity before it saves a plan', () => {
    const { service, controller } = controllerOver();
    const anonymous = requestFrom({ username: 'ops' });

    expect(() =>
      controller.createPlan({ name: 'Plus' } as never, anonymous),
    ).toThrow(UnauthorizedException);
    expect(() =>
      controller.updatePlan(planId, { price: 890 } as never, anonymous),
    ).toThrow(UnauthorizedException);
    expect(() => controller.deletePlan(planId, anonymous)).toThrow(
      UnauthorizedException,
    );
    expect(service.createPlan).not.toHaveBeenCalled();
    expect(service.updatePlan).not.toHaveBeenCalled();
    expect(service.deletePlan).not.toHaveBeenCalled();
  });
});
