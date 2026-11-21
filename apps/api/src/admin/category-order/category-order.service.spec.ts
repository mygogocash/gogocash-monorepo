import { ConflictException, ForbiddenException } from '@nestjs/common';
import { ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE } from '@gogocash/contracts';
import { MongoCategoryOrderAdapter } from './category-order.mongo.adapter';
import { CategoryOrderService } from './category-order.service';

const ID_A = '507f1f77bcf86cd799439011';
const ID_B = '507f1f77bcf86cd799439012';
const ID_C = '507f1f77bcf86cd799439013';

function leanActive(rows: Array<{ _id: string; sort_order?: number }>) {
  return {
    select: jest.fn().mockReturnValue({
      lean: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(rows),
      }),
    }),
  };
}

function makeService(
  rows: Array<{ _id: string; sort_order?: number }> = [
    { _id: ID_A, sort_order: 0 },
    { _id: ID_B, sort_order: 1 },
    { _id: ID_C },
  ],
) {
  const categoryModel = {
    find: jest.fn().mockReturnValue(leanActive(rows)),
    bulkWrite: jest.fn().mockResolvedValue({ ok: 1 }),
  };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const service = new CategoryOrderService(
    new MongoCategoryOrderAdapter(categoryModel as never),
    adminActivity as never,
  );
  return { service, categoryModel, adminActivity };
}

describe('CategoryOrderService (#4216)', () => {
  it('saves the exact active set and rewrites sort_order', async () => {
    const { service, categoryModel } = makeService();
    await expect(
      service.saveCategoryOrder([ID_C, ID_A, ID_B]),
    ).resolves.toEqual({ order: [ID_C, ID_A, ID_B] });
    expect(categoryModel.bulkWrite).toHaveBeenCalledWith([
      {
        updateOne: {
          filter: { _id: ID_C },
          update: { $set: { sort_order: 0 } },
        },
      },
      {
        updateOne: {
          filter: { _id: ID_A },
          update: { $set: { sort_order: 1 } },
        },
      },
      {
        updateOne: {
          filter: { _id: ID_B },
          update: { $set: { sort_order: 2 } },
        },
      },
    ]);
  });

  it('409s when the list is missing, extra, or repeated', async () => {
    const { service, categoryModel } = makeService();
    await expect(service.saveCategoryOrder([ID_A, ID_B])).rejects.toThrow(
      new ConflictException(ADMIN_V2_CATEGORY_ORDER_CHANGED_MESSAGE),
    );
    await expect(
      service.saveCategoryOrder([ID_A, ID_B, ID_C, '507f1f77bcf86cd799439099']),
    ).rejects.toThrow(ConflictException);
    await expect(service.saveCategoryOrder([ID_A, ID_A, ID_B])).rejects.toThrow(
      ConflictException,
    );
    expect(categoryModel.bulkWrite).not.toHaveBeenCalled();
  });

  it('refuses a country team before any write', async () => {
    const { service, categoryModel, adminActivity } = makeService();
    await expect(
      service.saveCategoryOrder([ID_C, ID_A, ID_B], {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      }),
    ).rejects.toThrow(
      new ForbiddenException(
        'Country teams cannot change worldwide brand settings.',
      ),
    );
    expect(categoryModel.find).not.toHaveBeenCalled();
    expect(categoryModel.bulkWrite).not.toHaveBeenCalled();
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('appends one category.order.updated activity per save', async () => {
    const { service, adminActivity } = makeService();
    await service.saveCategoryOrder([ID_C, ID_A, ID_B], undefined, {
      id: 'admin-1',
      label: 'Ops',
    });
    expect(adminActivity.append).toHaveBeenCalledTimes(1);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'category.order.updated',
        entity_type: 'category_order',
        entity_id: 'global',
        actor_id: 'admin-1',
        metadata: expect.objectContaining({
          changes: expect.arrayContaining([
            expect.objectContaining({ field: 'order' }),
          ]),
        }),
      }),
    );
  });
});
