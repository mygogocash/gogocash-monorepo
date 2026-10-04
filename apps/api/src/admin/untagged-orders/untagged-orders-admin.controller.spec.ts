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
 * per shop per Bangkok ISO week, for head office only, like the other
 * conversion-attribution screens (#2889).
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
    const { controller, weeklyReport } = build(HQ_ACCESS);
    await expect(controller.weekly({} as never)).resolves.toBe(report);
    expect(weeklyReport).toHaveBeenCalledWith();
  });

  it('refuses a country-scoped admin without reading anything', async () => {
    const { controller, weeklyReport } = build({
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    });
    await expect(controller.weekly({} as never)).rejects.toEqual(
      new ForbiddenException(UNTAGGED_ORDERS_HQ_ONLY),
    );
    expect(weeklyReport).not.toHaveBeenCalled();
  });

  it('sits behind the admin guards at the viewer tier', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      UntaggedOrdersAdminController,
    ) as unknown[];
    expect(guards).toEqual([AuthAdminGuard, RolesGuard]);
    expect(
      Reflect.getMetadata(ROLES_KEY, UntaggedOrdersAdminController),
    ).toEqual(['viewer']);
  });
});
