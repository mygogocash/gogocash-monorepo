import 'reflect-metadata';
import { ForbiddenException } from '@nestjs/common';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import {
  UNTAGGED_ORDERS_HQ_ONLY,
  UntaggedOrdersAdminController,
} from './untagged-orders-admin.controller';

/**
 * #3130 slice C — Conversion management → Untagged orders. Read-only counts
 * per shop per Bangkok ISO week, for head office only, like the held
 * conversions list (#2889). An untagged order has no member, so it has no
 * market to scope by; a country admin is refused rather than shown counts
 * from every market.
 */
describe('UntaggedOrdersAdminController', () => {
  const report = {
    timezone: 'Asia/Bangkok',
    threshold: 5,
    alert_enabled: false,
    weeks: [],
    rows: [],
  };

  function build(access: unknown) {
    const weeklyReport = jest.fn().mockResolvedValue(report);
    const resolveFromRequest = jest.fn().mockResolvedValue(access);
    const controller = new UntaggedOrdersAdminController(
      { weeklyReport } as never,
      { resolveFromRequest } as never,
    );
    return { controller, weeklyReport, resolveFromRequest };
  }

  it('returns the weekly report to a head-office admin', async () => {
    const { controller, weeklyReport, resolveFromRequest } = build(HQ_ACCESS);
    const request = {} as never;
    await expect(controller.weekly(request)).resolves.toBe(report);
    expect(resolveFromRequest).toHaveBeenCalledWith(request);
    expect(weeklyReport).toHaveBeenCalledWith();
  });

  it.each([
    [
      'country',
      { scope: { kind: 'country', countryCodes: ['TH'] }, countrySet: ['TH'] },
    ],
    [
      'region',
      {
        scope: { kind: 'region', regionSlugs: ['sea'] },
        countrySet: ['TH', 'VN', 'PH', 'LA'],
      },
    ],
    [
      'unassigned',
      { scope: { kind: 'country', countryCodes: [] }, countrySet: [] },
    ],
  ])(
    'refuses a %s-scoped admin without reading anything',
    async (_label, access) => {
      const { controller, weeklyReport } = build(access);
      await expect(controller.weekly({} as never)).rejects.toEqual(
        new ForbiddenException(UNTAGGED_ORDERS_HQ_ONLY),
      );
      expect(weeklyReport).not.toHaveBeenCalled();
    },
  );

  it('sits behind the admin guards at the viewer tier', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      UntaggedOrdersAdminController,
    ) as unknown[];
    expect(guards).toEqual([AuthAdminGuard, RolesGuard]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        UntaggedOrdersAdminController.prototype.weekly,
      ),
    ).toEqual(['viewer']);
  });
});
