import 'reflect-metadata';
import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import {
  SHOP_ORDERS_WATCH_HQ_ONLY,
  ShopOrdersWatchAdminController,
} from './shop-orders-watch-admin.controller';

const DAY_FORMAT_MESSAGE = 'Choose a day as yyyy-mm-dd.';

/**
 * #3133 F2 — Conversion management → Shop orders watch. Read-only: the saved
 * daily runs, for head office only, like untagged orders (#3130). A country,
 * region or unassigned admin is refused before anything is read.
 */
describe('ShopOrdersWatchAdminController', () => {
  const report = { retention_days: 90, runs: [], run: null };

  function build(access: unknown) {
    const read = jest.fn().mockResolvedValue(report);
    const resolveFromRequest = jest.fn().mockResolvedValue(access);
    const controller = new ShopOrdersWatchAdminController(
      { read } as never,
      { resolveFromRequest } as never,
    );
    return { controller, read, resolveFromRequest };
  }

  it('returns the saved runs, with no day, to a head-office admin', async () => {
    const { controller, read, resolveFromRequest } = build(HQ_ACCESS);
    const request = {} as never;
    await expect(controller.list(request)).resolves.toBe(report);
    expect(resolveFromRequest).toHaveBeenCalledWith(request);
    expect(read).toHaveBeenCalledWith(undefined);
  });

  it('passes a chosen day through as yyyy-mm-dd', async () => {
    const { controller, read } = build(HQ_ACCESS);
    await expect(controller.list({} as never, '2026-10-27')).resolves.toBe(
      report,
    );
    expect(read).toHaveBeenCalledWith('2026-10-27');
  });

  it.each([
    ['a word', 'yesterday'],
    ['a day without zero padding', '2026-1-1'],
    ['a repeated parameter', ['a', 'b']],
  ])('refuses %s as a day with a 400, without reading', async (_label, day) => {
    const { controller, read } = build(HQ_ACCESS);
    await expect(
      controller.list({} as never, day as unknown as string),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      controller.list({} as never, day as unknown as string),
    ).rejects.toMatchObject({ message: DAY_FORMAT_MESSAGE });
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['2026-10-27x', 'x2026-10-27', '2026-10-277'])(
    'refuses %s, a day with extra characters, with a 400, without reading',
    async (day) => {
      const { controller, read } = build(HQ_ACCESS);
      await expect(controller.list({} as never, day)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(read).not.toHaveBeenCalled();
    },
  );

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
      const { controller, read } = build(access);
      await expect(controller.list({} as never)).rejects.toEqual(
        new ForbiddenException(SHOP_ORDERS_WATCH_HQ_ONLY),
      );
      expect(read).not.toHaveBeenCalled();
    },
  );

  it('sits behind the admin guards at the viewer tier', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      ShopOrdersWatchAdminController,
    ) as unknown[];
    expect(guards).toEqual([AuthAdminGuard, RolesGuard]);
    expect(
      Reflect.getMetadata(
        ROLES_KEY,
        ShopOrdersWatchAdminController.prototype.list,
      ),
    ).toEqual(['viewer']);
  });
});
