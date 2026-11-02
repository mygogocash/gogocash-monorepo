import 'reflect-metadata';
import { PATH_METADATA } from '@nestjs/common/constants';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from '../permissions.decorator';
import { ROLES_KEY } from '../roles.decorator';
import { RolesGuard } from '../roles.guard';
import { CategoryOrderController } from './category-order.controller';

const GUARDS_METADATA = '__guards__';
const proto = CategoryOrderController.prototype as unknown as Record<
  string,
  object
>;

describe('CategoryOrderController (#4216)', () => {
  it('is mounted at admin behind the admin guards', () => {
    expect(Reflect.getMetadata(PATH_METADATA, CategoryOrderController)).toBe(
      'admin',
    );
    expect(
      Reflect.getMetadata(GUARDS_METADATA, CategoryOrderController),
    ).toEqual([AuthAdminGuard, RolesGuard]);
  });

  it('PUT category-order requires support + brands:manage', () => {
    expect(Reflect.getMetadata(ROLES_KEY, proto.saveOrder)).toEqual([
      'support',
    ]);
    expect(Reflect.getMetadata(PERMISSIONS_KEY, proto.saveOrder)).toEqual([
      'brands:manage',
    ]);
    expect(Reflect.getMetadata(PATH_METADATA, proto.saveOrder)).toBe(
      'category-order',
    );
  });

  it('delegates to the service with resolved access and actor', async () => {
    const saveCategoryOrder = jest
      .fn()
      .mockResolvedValue({ order: ['a', 'b'] });
    const resolveFromRequest = jest.fn().mockResolvedValue({
      scope: { kind: 'hq' },
      countrySet: null,
    });
    const controller = new CategoryOrderController(
      { saveCategoryOrder } as never,
      { resolveFromRequest } as never,
    );
    const req = {
      user: { sub: 'admin-1', email: 'ops@gogocash.co' },
    };
    await expect(
      controller.saveOrder({ order: ['a', 'b'] }, req as never),
    ).resolves.toEqual({ order: ['a', 'b'] });
    expect(resolveFromRequest).toHaveBeenCalledWith(req);
    expect(saveCategoryOrder).toHaveBeenCalledWith(
      ['a', 'b'],
      { scope: { kind: 'hq' }, countrySet: null },
      expect.objectContaining({ id: 'admin-1' }),
    );
  });
});
