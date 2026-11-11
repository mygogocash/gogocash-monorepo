import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { HQ_ACCESS } from '../scope/admin-geo-scope';
import { BrandPagesController } from './brand-pages.controller';
import {
  BrandListSummaryQueryDto,
  ListBrandPagesQueryDto,
  SetBrandMainLinkDto,
  UpdateBrandPageInfoDto,
} from './dto/brand-pages.dto';

const proto = BrandPagesController.prototype as unknown as Record<
  string,
  object
>;

describe('BrandPagesController', () => {
  it('is mounted at admin/brand-pages behind the admin guards', () => {
    expect(Reflect.getMetadata(PATH_METADATA, BrandPagesController)).toBe(
      'admin/brand-pages',
    );
    expect(Reflect.getMetadata('__guards__', BrandPagesController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
  });

  it.each([
    ['list', RequestMethod.GET, '/'],
    ['summary', RequestMethod.GET, 'summary'],
    ['get', RequestMethod.GET, ':brandId/:country'],
    ['updateInfo', RequestMethod.PATCH, ':brandId/:country'],
    ['setMainLink', RequestMethod.PUT, ':brandId/:country/main-link'],
  ])('routes %s', (method, verb, path) => {
    expect(Reflect.getMetadata(METHOD_METADATA, proto[method])).toBe(verb);
    expect(Reflect.getMetadata(PATH_METADATA, proto[method])).toBe(path);
  });

  it('lets any admin viewer read the pages and the #3971 summary', () => {
    for (const method of ['list', 'summary', 'get']) {
      expect(Reflect.getMetadata(ROLES_KEY, proto[method])).toEqual(['viewer']);
    }
  });

  it('given a summary request > then it passes the signed-in market access', async () => {
    const summary = jest.fn().mockResolvedValue({ summary: {} });
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS),
    };
    const controller = new BrandPagesController(
      { summary } as never,
      adminScope as never,
    );

    await controller.summary({ country: 'TH' }, {} as never);

    expect(summary).toHaveBeenCalledWith({ country: 'TH' }, HQ_ACCESS);
  });

  // #2890: the page's can_edit_info and can_make_main are worked out with the
  // access the saves get, so a page read passes the signed-in admin's access.
  it('PIN: given a page read > then it passes the signed-in market access, the one the saves get (#2890)', async () => {
    const thTeam = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const get = jest.fn().mockResolvedValue({ ok: true });
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(thTeam),
    };
    const controller = new BrandPagesController(
      { get } as never,
      adminScope as never,
    );
    const req = { user: { sub: 'admin-1' } } as never;

    await controller.get('b1', 'TH', req);

    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(get).toHaveBeenCalledWith('b1', 'TH', thTeam);
  });

  it('keeps writes at superadmin only, the same bar as the programme page save', () => {
    for (const method of ['updateInfo', 'setMainLink']) {
      expect(Reflect.getMetadata(ROLES_KEY, proto[method])).toEqual([
        'superadmin',
      ]);
      // A catalog permission would let a custom role past the superadmin
      // floor, below the programme page it writes through.
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, proto[method]),
      ).toBeUndefined();
    }
  });

  it('given a main-link request > then it passes the signed-in admin as the actor', async () => {
    const setMainLink = jest.fn().mockResolvedValue({ ok: true });
    const controller = new BrandPagesController({ setMainLink } as never);

    await controller.setMainLink(
      'b1',
      'TH',
      { offer_id: '65f0c0c0c0c0c0c0c0c0c0c0' },
      { user: { sub: 'admin-1', email: 'ops@gogocash.co' } } as never,
    );

    expect(setMainLink).toHaveBeenCalledWith(
      'b1',
      'TH',
      '65f0c0c0c0c0c0c0c0c0c0c0',
      HQ_ACCESS,
      expect.objectContaining({ id: 'admin-1' }),
    );
  });

  it('given a brand-info save > then it passes the signed-in admin, so the change is logged with who made it', async () => {
    const updateInfo = jest.fn().mockResolvedValue({ ok: true });
    const controller = new BrandPagesController({ updateInfo } as never);

    await controller.updateInfo(
      'b1',
      'TH',
      { name: 'Shopee' } as never,
      { user: { sub: 'admin-1', email: 'ops@gogocash.co' } } as never,
    );

    expect(updateInfo).toHaveBeenCalledWith(
      'b1',
      'TH',
      { name: 'Shopee' },
      HQ_ACCESS,
      expect.objectContaining({ id: 'admin-1' }),
    );
  });
});

describe('brand page DTOs', () => {
  it('given no country > then the list query is refused', async () => {
    const errors = await validate(plainToInstance(ListBrandPagesQueryDto, {}));
    expect(errors.map((e) => e.property)).toContain('country');
  });

  it('given a page and limit as text > then they become numbers', async () => {
    const dto = plainToInstance(ListBrandPagesQueryDto, {
      country: 'TH',
      page: '2',
      limit: '20',
    });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto).toMatchObject({ page: 2, limit: 20 });
  });

  it('given #3971 state/partner/sort outside their lists > then the list query is refused', async () => {
    const errors = await validate(
      plainToInstance(ListBrandPagesQueryDto, {
        country: 'TH',
        state: 'paused',
        partner: 'shopback',
        sort: 'rate',
      }),
    );
    expect(errors.map((e) => e.property).sort()).toEqual([
      'partner',
      'sort',
      'state',
    ]);
  });

  it('given #3971 accepted state/partner/sort > then the list query passes', async () => {
    const errors = await validate(
      plainToInstance(ListBrandPagesQueryDto, {
        country: 'TH',
        state: 'pending_review',
        partner: 'involve',
        sort: 'live_rate',
      }),
    );
    expect(errors).toHaveLength(0);
  });

  it('given no country > then the summary query is refused', async () => {
    const errors = await validate(
      plainToInstance(BrandListSummaryQueryDto, {}),
    );
    expect(errors.map((e) => e.property)).toContain('country');
  });

  it('given a Top Brands value that is not true/false > then the save is refused', async () => {
    const errors = await validate(
      plainToInstance(UpdateBrandPageInfoDto, { top_brands: 'yes' }),
    );
    expect(errors.map((e) => e.property)).toContain('top_brands');
  });

  it('given a main link that is not a programme id > then it is refused', async () => {
    const errors = await validate(
      plainToInstance(SetBrandMainLinkDto, { offer_id: 'shopee' }),
    );
    expect(errors.map((e) => e.property)).toContain('offer_id');
  });
});
