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
 * #3130 / #4955 — Untagged orders weekly + alert settings. HQ only.
 */
describe('UntaggedOrdersAdminController', () => {
  const report = {
    timezone: 'Asia/Bangkok',
    threshold: 5,
    alert_enabled: false,
    weeks: [],
    rows: [],
  };
  const settings = {
    weekly_threshold: 5,
    alert_enabled: false,
    source: 'env_fallback' as const,
  };

  function build(access: unknown) {
    const weeklyReport = jest.fn().mockResolvedValue(report);
    const read = jest.fn().mockResolvedValue(settings);
    const update = jest.fn().mockResolvedValue({
      weekly_threshold: 7,
      alert_enabled: true,
      source: 'stored' as const,
    });
    const resolveFromRequest = jest.fn().mockResolvedValue(access);
    const append = jest.fn().mockResolvedValue(undefined);
    const controller = new UntaggedOrdersAdminController(
      { weeklyReport } as never,
      { read, update } as never,
      { resolveFromRequest } as never,
      { append } as never,
    );
    return {
      controller,
      weeklyReport,
      read,
      update,
      resolveFromRequest,
      append,
    };
  }

  it('returns the weekly report to a head-office admin', async () => {
    const { controller, weeklyReport, resolveFromRequest } = build(HQ_ACCESS);
    const request = {} as never;
    await expect(controller.weekly(request)).resolves.toBe(report);
    expect(resolveFromRequest).toHaveBeenCalledWith(request);
    expect(weeklyReport).toHaveBeenCalledWith();
  });

  it('returns alert settings to HQ (#4955)', async () => {
    const { controller, read } = build(HQ_ACCESS);
    await expect(controller.getSettings({} as never)).resolves.toEqual(
      settings,
    );
    expect(read).toHaveBeenCalled();
  });

  it('patches settings, appends activity, and returns stored view (#4955)', async () => {
    const { controller, update, append } = build(HQ_ACCESS);
    const request = {
      user: { sub: 'admin-1', username: 'ops' },
    } as never;
    await expect(
      controller.patchSettings(
        { weekly_threshold: 7, alert_enabled: true },
        request,
      ),
    ).resolves.toEqual({
      weekly_threshold: 7,
      alert_enabled: true,
      source: 'stored',
    });
    expect(update).toHaveBeenCalledWith(
      { weekly_threshold: 7, alert_enabled: true },
      'admin-1',
    );
    expect(append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'untagged_orders.settings_updated',
      }),
    );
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
      const { controller, weeklyReport, read } = build(access);
      await expect(controller.weekly({} as never)).rejects.toEqual(
        new ForbiddenException(UNTAGGED_ORDERS_HQ_ONLY),
      );
      await expect(controller.getSettings({} as never)).rejects.toEqual(
        new ForbiddenException(UNTAGGED_ORDERS_HQ_ONLY),
      );
      expect(weeklyReport).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    },
  );

  it('sits behind the admin guards at the viewer tier for reads', () => {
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
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        UntaggedOrdersAdminController.prototype.getSettings,
      ),
    ).toEqual(['viewer']);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        UntaggedOrdersAdminController.prototype.patchSettings,
      ),
    ).toEqual(['approver']);
  });
});
