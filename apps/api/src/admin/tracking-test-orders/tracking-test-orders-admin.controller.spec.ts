import 'reflect-metadata';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

import { TrackingTestOrdersAdminController } from './tracking-test-orders-admin.controller';

const HQ = { scope: { kind: 'all' }, countrySet: 'all' as const };
const TH = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

function makeController(access: unknown = HQ) {
  const testOrders = {
    list: jest.fn().mockResolvedValue([{ id: 'r1' }]),
    record: jest.fn().mockResolvedValue({
      id: 'r2',
      platform: 'ios',
      app_version: '1.0.12 (49)',
      shop_name: 'Lazada TH',
      result: 'waiting',
    }),
    updateResult: jest.fn().mockResolvedValue({
      id: 'r2',
      platform: 'ios',
      app_version: '1.0.12 (49)',
      shop_name: 'Lazada TH',
      result: 'tracked',
    }),
  };
  const adminScope = {
    resolveFromRequest: jest.fn().mockResolvedValue(access),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  return {
    testOrders,
    adminActivity,
    controller: new TrackingTestOrdersAdminController(
      testOrders as never,
      adminScope as never,
      adminActivity as never,
    ),
  };
}

const request = (
  user: Record<string, unknown> = { sub: 'admin-1', username: 'ops' },
) => ({ user }) as never;

const BODY = {
  tested_at: '2026-10-28T09:15:00.000Z',
  platform: 'ios',
  app_version: '1.0.12 (49)',
  shop_name: 'Lazada TH',
};

describe('TrackingTestOrdersAdminController (#3133 B4)', () => {
  it('lists for HQ, passing a numeric limit through', async () => {
    const { controller, testOrders } = makeController();

    await expect(controller.list(request(), '25')).resolves.toEqual({
      items: [{ id: 'r1' }],
    });
    expect(testOrders.list).toHaveBeenCalledWith(25);

    await controller.list(request(), 'abc');
    expect(testOrders.list).toHaveBeenLastCalledWith(undefined);
  });

  it('refuses a country-scoped admin on all three routes, and reads, writes and logs nothing', async () => {
    const { controller, testOrders, adminActivity } = makeController(TH);

    await expect(controller.list(request())).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      controller.record({} as never, request()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      controller.updateResult('x', {} as never, request()),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(testOrders.list).not.toHaveBeenCalled();
    expect(testOrders.record).not.toHaveBeenCalled();
    expect(testOrders.updateResult).not.toHaveBeenCalled();
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('records with the signed-in admin as who, and logs it', async () => {
    const { controller, testOrders, adminActivity } = makeController();

    await controller.record(BODY as never, request());

    expect(testOrders.record).toHaveBeenCalledWith(BODY, {
      id: 'admin-1',
      label: 'ops',
    });
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: 'admin-1',
        actor_label: 'ops',
        action: 'tracking_test_order.recorded',
        entity_type: 'tracking_test_order',
        entity_id: 'r2',
        metadata: {
          platform: 'ios',
          app_version: '1.0.12 (49)',
          result: 'waiting',
        },
      }),
    );
  });

  it('sets a result and logs it', async () => {
    const { controller, testOrders, adminActivity } = makeController();
    const id = '652a3ed1d92d82000b8b5036';

    await controller.updateResult(
      id,
      { result: 'tracked' } as never,
      request(),
    );

    expect(testOrders.updateResult).toHaveBeenCalledWith(
      id,
      { result: 'tracked' },
      { id: 'admin-1', label: 'ops' },
    );
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'tracking_test_order.result_updated',
        entity_id: 'r2',
        metadata: { result: 'tracked' },
      }),
    );
  });

  it('refuses a session with no admin identity before writing', async () => {
    const { controller, testOrders, adminActivity } = makeController();

    await expect(
      controller.record({} as never, request({})),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(testOrders.record).not.toHaveBeenCalled();
    expect(adminActivity.append).not.toHaveBeenCalled();
  });
});
