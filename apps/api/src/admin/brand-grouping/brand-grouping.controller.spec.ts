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
import { BrandGroupingController } from './brand-grouping.controller';
import {
  ApplyBrandGroupingDto,
  PreviewBrandGroupingDto,
} from './brand-grouping.dto';

const proto = BrandGroupingController.prototype as unknown as Record<
  string,
  object
>;
const ID = '65f0c0c0c0c0c0c0c0c0c0c0';
const REQ = { user: { sub: 'admin-1', email: 'ops@gogocash.co' } } as never;

describe('BrandGroupingController (#2875)', () => {
  it('is mounted at admin/brand-grouping behind the admin guards', () => {
    expect(Reflect.getMetadata(PATH_METADATA, BrandGroupingController)).toBe(
      'admin/brand-grouping',
    );
    expect(Reflect.getMetadata('__guards__', BrandGroupingController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
  });

  it.each([
    ['list', RequestMethod.GET, '/'],
    ['preview', RequestMethod.POST, 'preview'],
    ['apply', RequestMethod.POST, '/'],
    ['undo', RequestMethod.POST, ':id/undo'],
  ])('routes %s', (method, verb, path) => {
    expect(Reflect.getMetadata(METHOD_METADATA, proto[method])).toBe(verb);
    expect(Reflect.getMetadata(PATH_METADATA, proto[method])).toBe(path);
  });

  it('keeps the whole tool at superadmin, with no catalog permission that could lower the bar', () => {
    for (const method of ['list', 'preview', 'apply', 'undo']) {
      expect(Reflect.getMetadata(ROLES_KEY, proto[method])).toEqual([
        'superadmin',
      ]);
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, proto[method]),
      ).toBeUndefined();
    }
  });

  it('given an apply > then the signed-in admin is passed as the actor', async () => {
    const apply = jest.fn().mockResolvedValue({ grouping: {} });
    const controller = new BrandGroupingController({ apply } as never);
    const dto = { country: 'TH', offer_ids: [ID], request_id: 'req-1234' };

    await controller.apply(dto as never, REQ);

    expect(apply).toHaveBeenCalledWith(
      dto,
      HQ_ACCESS,
      expect.objectContaining({ id: 'admin-1' }),
    );
  });

  it('given an undo > then the signed-in admin is passed as the actor', async () => {
    const undo = jest.fn().mockResolvedValue({ grouping: {} });
    const controller = new BrandGroupingController({ undo } as never);

    await controller.undo(ID, REQ);

    expect(undo).toHaveBeenCalledWith(
      ID,
      HQ_ACCESS,
      expect.objectContaining({ id: 'admin-1' }),
    );
  });

  it('given a session with no identity > then apply is refused before the service', async () => {
    const apply = jest.fn();
    const controller = new BrandGroupingController({ apply } as never);

    await expect(
      controller.apply({} as never, { user: {} } as never),
    ).rejects.toThrow();
    expect(apply).not.toHaveBeenCalled();
  });
});

describe('brand grouping DTOs', () => {
  it('given no links > then preview is refused', async () => {
    const errors = await validate(
      plainToInstance(PreviewBrandGroupingDto, {
        country: 'TH',
        offer_ids: [],
      }),
    );
    expect(errors.map((e) => e.property)).toContain('offer_ids');
  });

  it('given a link id that is not an id > then preview is refused', async () => {
    const errors = await validate(
      plainToInstance(PreviewBrandGroupingDto, {
        country: 'TH',
        offer_ids: ['shopee'],
      }),
    );
    expect(errors.map((e) => e.property)).toContain('offer_ids');
  });

  it('given an apply with no request id > then it is refused', async () => {
    const errors = await validate(
      plainToInstance(ApplyBrandGroupingDto, {
        country: 'TH',
        offer_ids: [ID],
        brand_name: 'Shopee',
      }),
    );
    expect(errors.map((e) => e.property)).toContain('request_id');
  });
});
