import { ForbiddenException } from '@nestjs/common';

import { HQ_ACCESS } from '../admin/scope/admin-geo-scope';
import { PERMISSIONS_KEY } from '../admin/permissions.decorator';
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
