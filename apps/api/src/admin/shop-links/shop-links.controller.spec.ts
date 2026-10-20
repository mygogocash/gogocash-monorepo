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
import {
  ApplyXtraImportDto,
  CreateShopLinkDto,
  ListShopLinksQueryDto,
  PreviewXtraImportDto,
  UpdateShopLinkDto,
} from './dto/shop-links.dto';
import { ShopLinksController } from './shop-links.controller';

const proto = ShopLinksController.prototype as unknown as Record<
  string,
  object
>;

async function errorsFor<T extends object>(cls: new () => T, body: object) {
  const errors = await validate(plainToInstance(cls, body));
  return errors.flatMap((e) => Object.values(e.constraints ?? {}));
}

describe('ShopLinksController (#2835)', () => {
  it('is mounted at admin/shop-links behind the admin guards', () => {
    expect(Reflect.getMetadata(PATH_METADATA, ShopLinksController)).toBe(
      'admin/shop-links',
    );
    expect(Reflect.getMetadata('__guards__', ShopLinksController)).toEqual(
      expect.arrayContaining([AuthAdminGuard, RolesGuard]),
    );
  });

  it.each([
    ['list', RequestMethod.GET, '/'],
    ['programmes', RequestMethod.GET, 'programmes'],
    ['get', RequestMethod.GET, ':id'],
    ['create', RequestMethod.POST, '/'],
    ['update', RequestMethod.PATCH, ':id'],
    ['previewXtraImport', RequestMethod.POST, 'xtra-import/preview'],
    ['applyXtraImport', RequestMethod.POST, 'xtra-import'],
  ])('routes %s', (method, verb, path) => {
    expect(Reflect.getMetadata(METHOD_METADATA, proto[method])).toBe(verb);
    expect(Reflect.getMetadata(PATH_METADATA, proto[method])).toBe(path);
  });

  it('declares programmes before :id so the word is not read as an id', () => {
    const names = Object.getOwnPropertyNames(ShopLinksController.prototype);
    expect(names.indexOf('programmes')).toBeLessThan(names.indexOf('get'));
  });

  it('lets any admin viewer read', () => {
    for (const method of ['list', 'programmes', 'get']) {
      expect(Reflect.getMetadata(ROLES_KEY, proto[method])).toEqual(['viewer']);
    }
  });

  it('keeps writes at superadmin, the same bar as the brand page and offer saves', () => {
    for (const method of [
      'create',
      'update',
      'previewXtraImport',
      'applyXtraImport',
    ]) {
      expect(Reflect.getMetadata(ROLES_KEY, proto[method])).toEqual([
        'superadmin',
      ]);
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, proto[method]),
      ).toBeUndefined();
    }
  });

  it('given a create > passes the signed-in admin as the actor', async () => {
    const create = jest.fn().mockResolvedValue({ id: 'x' });
    const controller = new ShopLinksController(
      { create } as never,
      {} as never,
    );
    const dto = { shop_name: 'A' } as CreateShopLinkDto;
    await controller.create(dto, {
      user: { sub: 'admin-1', email: 'ops@gogocash.co' },
    } as never);
    expect(create).toHaveBeenCalledWith(
      dto,
      HQ_ACCESS,
      expect.objectContaining({ id: 'admin-1' }),
    );
  });

  it('given an Xtra import > passes the signed-in admin as the actor', async () => {
    const apply = jest.fn().mockResolvedValue({ created: 0 });
    const controller = new ShopLinksController(
      {} as never,
      {
        apply,
      } as never,
    );
    const dto = {
      country: 'TH',
      plan_hash: 'a'.repeat(64),
      confirm: true,
    } as ApplyXtraImportDto;
    await controller.applyXtraImport(dto, {
      user: { sub: 'admin-1', email: 'ops@gogocash.co' },
    } as never);
    expect(apply).toHaveBeenCalledWith(
      dto,
      HQ_ACCESS,
      expect.objectContaining({ id: 'admin-1' }),
    );
  });

  describe('Xtra import DTOs', () => {
    it('accepts a preview for one country and upper-cases it', async () => {
      const dto = plainToInstance(PreviewXtraImportDto, { country: 'th' });
      expect(await validate(dto)).toEqual([]);
      expect(dto.country).toBe('TH');
    });

    it('needs the preview hash and an explicit confirm to apply', async () => {
      const valid = { country: 'TH', plan_hash: 'a'.repeat(64), confirm: true };
      expect(await errorsFor(ApplyXtraImportDto, valid)).toEqual([]);
      expect(
        await errorsFor(ApplyXtraImportDto, { ...valid, confirm: false }),
      ).toContain('Confirm the import to apply it.');
      expect(
        await errorsFor(ApplyXtraImportDto, { ...valid, confirm: 'true' }),
      ).toContain('Confirm the import to apply it.');
      expect(
        await errorsFor(ApplyXtraImportDto, { ...valid, plan_hash: 'x' }),
      ).toContain('plan_hash must come from a preview.');
    });
  });

  describe('DTOs', () => {
    const valid = {
      shop_name: '  Xiaomi Thailand ',
      marketplace: 'shopee',
      country: 'th',
      shop_url: 'https://shopee.co.th/xiaomi',
      cashback_rate: 2.5,
      offer_id: '65f0c0c0c0c0c0c0c0c0c0c0',
    };

    it('accepts a valid create and normalises name and country', async () => {
      const dto = plainToInstance(CreateShopLinkDto, valid);
      expect(await validate(dto)).toEqual([]);
      expect(dto.shop_name).toBe('Xiaomi Thailand');
      expect(dto.country).toBe('TH');
    });

    it.each([
      [{ shop_name: '   ' }, 'Enter the shop name.'],
      [{ marketplace: 'tiktok' }, 'Pick Shopee or Lazada.'],
      [{ country: 'Thailand' }, 'country must be a 2-letter code, e.g. TH'],
      [
        { cashback_rate: 2.555 },
        'Cashback rate must be a number with at most 2 decimals.',
      ],
      [{ cashback_rate: -1 }, 'Cashback rate cannot be below 0%.'],
      [{ cashback_rate: 101 }, 'Cashback rate cannot be above 100%.'],
      [{ offer_id: 'nope' }, 'Pick the programme this shop goes through.'],
      [{ xtra_valid_until: 'soon' }, 'Xtra end must be a date.'],
    ])('refuses %j', async (patch, message) => {
      expect(
        await errorsFor(CreateShopLinkDto, { ...valid, ...patch }),
      ).toContain(message);
    });

    it('lets an edit clear the logo and Xtra dates with null', async () => {
      expect(
        await errorsFor(UpdateShopLinkDto, {
          logo_url: null,
          xtra_valid_from: null,
          xtra_valid_until: null,
        }),
      ).toEqual([]);
    });

    it('accepts list filters and refuses an unknown switch value', async () => {
      expect(
        await errorsFor(ListShopLinksQueryDto, {
          marketplace: 'lazada',
          country: 'th',
          enabled: 'true',
          page: '2',
        }),
      ).toEqual([]);
      expect(
        (await errorsFor(ListShopLinksQueryDto, { enabled: 'yes' })).length,
      ).toBeGreaterThan(0);
    });
  });
});
