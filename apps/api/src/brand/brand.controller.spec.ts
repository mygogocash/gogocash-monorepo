import { ForbiddenException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

import { HQ_ACCESS, type AdminGeoAccess } from '../admin/scope/admin-geo-scope';
import { PERMISSIONS_KEY } from '../admin/permissions.decorator';
import { ROLES_KEY } from '../admin/roles.decorator';
import { BrandController } from './brand.controller';

describe('BrandController merchandising permissions', () => {
  it('requires brands:manage on brand writes so a custom role can pass', () => {
    const writes = ['create', 'update', 'updateMedia', 'remove'] as const;

    for (const method of writes) {
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, BrandController.prototype[method]),
      ).toEqual(['brands:manage']);
    }
  });

  it('asks the same permission to check a delete as to delete (#2875)', () => {
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        BrandController.prototype.deleteWarnings,
      ),
    ).toEqual(['brands:manage']);
  });

  it('does not open affiliate-integration writes through brands:manage', () => {
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        BrandController.prototype.attachIntegration,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        BrandController.prototype.previewBulkAttachTracking,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        BrandController.prototype.commitBulkAttachTracking,
      ),
    ).toBeUndefined();
  });
});

describe('BrandController delete (#2875)', () => {
  const setup = () => {
    const brandService = {
      softDelete: jest
        .fn()
        .mockResolvedValue({ id: 'brand-1', disabled: true }),
      deleteWarnings: jest.fn().mockResolvedValue({ warnings: [] }),
    };
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(HQ_ACCESS),
    };
    const controller = new BrandController(
      brandService as never,
      adminScope as never,
      {} as never, // BrandCountriesService
    );
    return { controller, brandService };
  };
  const request = (role: string) =>
    ({
      user: { sub: 'admin-1', email: 'ops@gogocash.co', role },
    }) as never;

  it('without force > passes force: false, so the service guard applies', async () => {
    const { controller, brandService } = setup();

    await controller.remove('brand-1', request('support'));

    expect(brandService.softDelete).toHaveBeenCalledWith(
      'brand-1',
      HQ_ACCESS,
      { id: 'admin-1', label: 'ops@gogocash.co' },
      { force: false },
    );
  });

  it('with force from a non-superadmin > refuses before the service runs', () => {
    const { controller, brandService } = setup();

    expect(() =>
      controller.remove('brand-1', request('approver'), 'true'),
    ).toThrow(ForbiddenException);
    expect(brandService.softDelete).not.toHaveBeenCalled();
  });

  it('with force from a superadmin > passes force: true', async () => {
    const { controller, brandService } = setup();

    await controller.remove('brand-1', request('superadmin'), 'true');

    expect(brandService.softDelete).toHaveBeenCalledWith(
      'brand-1',
      HQ_ACCESS,
      { id: 'admin-1', label: 'ops@gogocash.co' },
      { force: true },
    );
  });

  it('with any other force value > is not a forced delete', async () => {
    const { controller, brandService } = setup();

    await controller.remove('brand-1', request('support'), '1');

    expect(brandService.softDelete).toHaveBeenCalledWith(
      'brand-1',
      HQ_ACCESS,
      expect.anything(),
      { force: false },
    );
  });

  it('delete warnings > checks the brand within the admin scope', async () => {
    const { controller, brandService } = setup();

    await controller.deleteWarnings('brand-1', request('support'));

    expect(brandService.deleteWarnings).toHaveBeenCalledWith(
      'brand-1',
      HQ_ACCESS,
    );
  });
});

describe('BrandController switch (#3981)', () => {
  const COUNTRY_ACCESS: AdminGeoAccess = {
    scope: { kind: 'country', countryCodes: ['TH'] },
    countrySet: ['TH'],
  };
  const setup = (access: AdminGeoAccess = HQ_ACCESS) => {
    const brandService = {
      softDelete: jest
        .fn()
        .mockResolvedValue({ id: 'brand-1', disabled: true }),
      switchBrand: jest.fn().mockResolvedValue({
        id: 'brand-1',
        on: false,
        programs: 4,
        switched_off: null,
      }),
    };
    const adminScope = {
      resolveFromRequest: jest.fn().mockResolvedValue(access),
    };
    const controller = new BrandController(
      brandService as never,
      adminScope as never,
      {} as never, // BrandCountriesService
    );
    return { controller, brandService, adminScope };
  };
  const request = (role: string) =>
    ({
      user: { sub: 'admin-1', email: 'ops@gogocash.co', role },
    }) as never;
  const handler = () =>
    (BrandController.prototype as unknown as Record<string, object>)
      .switchBrand;

  it('is PATCH /brand/:id/switch', () => {
    expect(Reflect.getMetadata(PATH_METADATA, handler())).toBe(':id/switch');
    expect(Reflect.getMetadata(METHOD_METADATA, handler())).toBe(
      RequestMethod.PATCH,
    );
  });

  it('asks the same role and permission as the delete', () => {
    const remove = BrandController.prototype.remove;
    expect(Reflect.getMetadata(ROLES_KEY, handler())).toEqual(['support']);
    expect(Reflect.getMetadata(ROLES_KEY, handler())).toEqual(
      Reflect.getMetadata(ROLES_KEY, remove),
    );
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler())).toEqual([
      'brands:manage',
    ]);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, handler())).toEqual(
      Reflect.getMetadata(PERMISSIONS_KEY, remove),
    );
  });

  it('switches within the admin scope, recorded under the signed-in admin', async () => {
    const { controller, brandService, adminScope } = setup(COUNTRY_ACCESS);
    const req = request('support');

    await controller.switchBrand(
      'brand-1',
      { on: false, reason: 'Partner contract paused' },
      req,
    );

    expect(adminScope.resolveFromRequest).toHaveBeenCalledWith(req);
    expect(brandService.switchBrand).toHaveBeenCalledWith(
      'brand-1',
      { on: false, reason: 'Partner contract paused' },
      COUNTRY_ACCESS,
      { id: 'admin-1', label: 'ops@gogocash.co' },
    );
    expect(brandService.softDelete).not.toHaveBeenCalled();
  });

  it('answers what the service answers', async () => {
    const { controller } = setup();

    await expect(
      controller.switchBrand('brand-1', { on: true }, request('support')),
    ).resolves.toEqual({
      id: 'brand-1',
      on: false,
      programs: 4,
      switched_off: null,
    });
  });

  it('leaves DELETE /brand/:id as it was: no reason, and force stays superadmin', async () => {
    const { controller, brandService } = setup();

    await controller.remove('brand-1', request('support'));
    expect(brandService.softDelete).toHaveBeenCalledWith(
      'brand-1',
      HQ_ACCESS,
      { id: 'admin-1', label: 'ops@gogocash.co' },
      { force: false },
    );
    expect(brandService.switchBrand).not.toHaveBeenCalled();
    expect(() =>
      controller.remove('brand-1', request('support'), 'true'),
    ).toThrow(ForbiddenException);
  });
});
