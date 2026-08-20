import { GUARDS_METADATA } from '@nestjs/common/constants';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from 'src/admin/permissions.decorator';
import { ROLES_KEY } from 'src/admin/roles.decorator';
import { RolesGuard } from 'src/admin/roles.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { CouponInsightsController } from './coupon-insights.controller';

describe('CouponInsightsController', () => {
  const service = {
    getInsights: jest.fn(),
    recordEngagement: jest.fn(),
    recordRedemption: jest.fn(),
  };
  const controller = new CouponInsightsController(service as never);

  beforeEach(() => jest.clearAllMocks());

  it('allows rate-limited view/copy collection but protects insights and redemption writes', () => {
    const guardsFor = (method: keyof CouponInsightsController) =>
      Reflect.getMetadata(
        GUARDS_METADATA,
        CouponInsightsController.prototype[method],
      ) ?? [];

    expect(guardsFor('recordEngagement')).toContain(RateLimitGuard);
    expect(guardsFor('getInsights')).toContain(AuthAdminGuard);
    expect(guardsFor('recordRedemption')).toContain(AuthAdminGuard);
    expect(guardsFor('recordRedemption')).toContain(RolesGuard);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        CouponInsightsController.prototype.recordRedemption,
      ),
    ).toEqual(['support']);
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        CouponInsightsController.prototype.recordRedemption,
      ),
    ).toEqual(['coupon:manage']);
  });

  it('delegates using the coupon id and validated DTOs', async () => {
    const engagement = {
      eventId: 'view-page-123456',
      eventType: 'view',
    } as const;
    const redemption = { referenceId: 'merchant-order-42' };
    const query = { limit: 25, page: 2 };

    await controller.recordEngagement('coupon-1', engagement);
    await controller.recordRedemption('coupon-1', redemption, {
      user: {
        email: 'operator@gogocash.co',
        sub: 'admin-42',
      },
    } as never);
    await controller.getInsights('coupon-1', query);

    expect(service.recordEngagement).toHaveBeenCalledWith(
      'coupon-1',
      engagement,
    );
    expect(service.recordRedemption).toHaveBeenCalledWith(
      'coupon-1',
      redemption,
      {
        adminEmail: 'operator@gogocash.co',
        adminId: 'admin-42',
      },
      HQ_ACCESS,
    );
    expect(service.getInsights).toHaveBeenCalledWith(
      'coupon-1',
      query,
      HQ_ACCESS,
    );
  });

  it('fails closed when an authenticated token has no auditable operator id', async () => {
    await expect(
      controller.recordRedemption(
        'coupon-1',
        { referenceId: 'merchant-order-42' },
        { user: { email: 'operator@gogocash.co' } } as never,
      ),
    ).rejects.toThrow('missing an operator identity');
    expect(service.recordRedemption).not.toHaveBeenCalled();
  });
});
