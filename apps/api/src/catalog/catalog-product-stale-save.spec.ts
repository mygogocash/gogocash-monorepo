import {
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE,
  ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE,
  type AdminV2CatalogProductStockSave,
} from '@gogocash/contracts';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { Types } from 'mongoose';

import { CatalogService } from './catalog.service';
import type { UpdateCatalogProductDto } from './dto/catalog.dto';

/*
 * #4369: page 69 (Inventory) saves stock through PUT
 * /admin/catalog/products/:id with the updatedAt it read as
 * expected_updated_at (the #4380 contract). A save made against an older
 * version is refused with 409 CATALOG_PRODUCT_CHANGED and the stock as it is
 * now, and the check rides in the write itself, so two saves from one
 * version never both land.
 */

const PRODUCT_ID = new Types.ObjectId('64b7f5f6f1f1f1f1f1f1f101');
const BRAND_ID = new Types.ObjectId('64b7f5f6f1f1f1f1f1f1f1b1');
const LOADED = '2026-10-30T01:00:00.000Z';
const ADMIN = { userId: 'admin-1', email: 'ops@gogocash.co' };

type StoredProduct = {
  _id: Types.ObjectId;
  brand_id: Types.ObjectId;
  title: string;
  inventory_quantity: number;
  reserved_quantity: number;
  variants: Array<{
    sku: string;
    inventory_quantity: number;
    reserved_quantity: number;
    active: boolean;
  }>;
  createdAt: Date;
  updatedAt: Date;
};

function copyOf(doc: StoredProduct): StoredProduct {
  return {
    ...doc,
    variants: doc.variants.map((variant) => ({ ...variant })),
    createdAt: new Date(doc.createdAt),
    updatedAt: new Date(doc.updatedAt),
  };
}

/**
 * The stored product behind the save, shaped the way Mongoose hands it over:
 * lean documents with Date timestamps, and every update that matches moves
 * updatedAt on (the schema keeps timestamps). A filter's updatedAt is compared
 * as an instant, as Mongoose casts it to a Date. Each exec() reads or writes
 * when it is called, as one MongoDB operation does, and resolves on a later
 * turn, so two saves interleave.
 */
function storedProduct() {
  let doc: StoredProduct = {
    _id: PRODUCT_ID,
    brand_id: BRAND_ID,
    title: 'Tee',
    inventory_quantity: 5,
    reserved_quantity: 2,
    variants: [
      {
        sku: 'TEE-L',
        inventory_quantity: 3,
        reserved_quantity: 1,
        active: true,
      },
    ],
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
    updatedAt: new Date(LOADED),
  };
  const later = <T>(value: T) =>
    new Promise<T>((resolve) => setImmediate(() => resolve(value)));
  const query = (run: () => StoredProduct | null) => ({
    lean: () => ({ exec: () => later(run()) }),
  });
  const isProduct = (id: unknown) => String(id) === String(doc._id);
  const update = (
    filter: Record<string, unknown>,
    change: Record<string, unknown>,
  ) =>
    query(() => {
      if (!isProduct(filter._id)) return null;
      if (
        filter.updatedAt !== undefined &&
        new Date(filter.updatedAt as string | Date).getTime() !==
          doc.updatedAt.getTime()
      ) {
        return null;
      }
      if (Object.keys(change).join() !== '$set') {
        throw new Error('the fake applies $set only');
      }
      doc = {
        ...copyOf(doc),
        ...(change.$set as Partial<StoredProduct>),
        updatedAt: new Date(doc.updatedAt.getTime() + 1000),
      };
      return copyOf(doc);
    });
  const model = {
    findById: jest.fn((id: unknown) =>
      query(() => (isProduct(id) ? copyOf(doc) : null)),
    ),
    findOneAndUpdate: jest.fn(
      (
        filter: Record<string, unknown>,
        change: Record<string, unknown>,
        _options?: unknown,
      ) => update(filter, change),
    ),
    // Mongoose's shorthand for findOneAndUpdate({ _id: id }, ...).
    findByIdAndUpdate: jest.fn(
      (id: unknown, change: Record<string, unknown>, _options?: unknown) =>
        update({ _id: id }, change),
    ),
  };
  return { model, now: () => copyOf(doc) };
}

function serviceFor() {
  const stored = storedProduct();
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  const brandModel = {
    findById: jest.fn(() => ({
      lean: () => ({
        exec: () => Promise.resolve({ _id: BRAND_ID, is_global: true }),
      }),
    })),
  };
  const service = new CatalogService(
    {} as never,
    stored.model as never,
    brandModel as never,
    undefined,
    adminActivity as never,
  );
  const save = (body: AdminV2CatalogProductStockSave) =>
    service.updateProduct(
      String(PRODUCT_ID),
      body as UpdateCatalogProductDto,
      ADMIN,
    );
  return { stored, adminActivity, save };
}

describe('CatalogService.updateProduct, stale stock save (#4369)', () => {
  it('two saves from one version > the first lands, the second gets 409 CATALOG_PRODUCT_CHANGED with the stock the first saved', async () => {
    const { stored, adminActivity, save } = serviceFor();

    const first = await save({
      inventory_quantity: 9,
      expected_updated_at: LOADED,
    });
    const second = await save({
      inventory_quantity: 4,
      expected_updated_at: LOADED,
    }).then(
      () => 'landed',
      (error: unknown) => error,
    );

    expect(first.inventory_quantity).toBe(9);
    expect(second).toBeInstanceOf(ConflictException);
    expect((second as ConflictException).getResponse()).toEqual({
      code: ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE,
      message: ADMIN_V2_CATALOG_PRODUCT_CHANGED_MESSAGE,
      current_stock: {
        inventory_quantity: 9,
        variants: { 'TEE-L': 3 },
        updated_at: stored.now().updatedAt.toISOString(),
      },
    });
    expect(stored.now().inventory_quantity).toBe(9);
    // One event for the save that landed, none for the refused one.
    expect(adminActivity.append).toHaveBeenCalledTimes(1);
  });

  it('two saves at once from one version > exactly one lands, and the other is told the stock it saved', async () => {
    const { stored, save } = serviceFor();

    const results = await Promise.allSettled([
      save({ inventory_quantity: 9, expected_updated_at: LOADED }),
      save({ inventory_quantity: 4, expected_updated_at: LOADED }),
    ]);

    const refused = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    );
    expect(
      results.filter((result) => result.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const kept = stored.now().inventory_quantity;
    expect([9, 4]).toContain(kept);
    expect(refused[0].reason).toBeInstanceOf(ConflictException);
    expect(
      (refused[0].reason as ConflictException).getResponse(),
    ).toMatchObject({
      code: ADMIN_V2_CATALOG_PRODUCT_CHANGED_CODE,
      current_stock: { inventory_quantity: kept },
    });
  });

  it('the version rides in the one findOneAndUpdate that saves, and is never stored', async () => {
    const { stored, save } = serviceFor();

    await save({ inventory_quantity: 9, expected_updated_at: LOADED });

    expect(stored.model.findByIdAndUpdate).not.toHaveBeenCalled();
    expect(stored.model.findOneAndUpdate).toHaveBeenCalledTimes(1);
    expect(stored.model.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: PRODUCT_ID, updatedAt: new Date(LOADED) },
      { $set: { updated_by: 'ops@gogocash.co', inventory_quantity: 9 } },
      { returnDocument: 'after' },
    );
  });

  it('a version that is not a date > 400, and nothing is read or written', async () => {
    const { stored, save } = serviceFor();

    await expect(
      save({ inventory_quantity: 9, expected_updated_at: 'yesterday' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(stored.model.findById).not.toHaveBeenCalled();
    expect(stored.now().inventory_quantity).toBe(5);
  });

  it('a save with no version (or a null one) lands as before, even after the version moved, with one catalog.product.updated event each', async () => {
    const { stored, adminActivity, save } = serviceFor();
    await save({ inventory_quantity: 9, expected_updated_at: LOADED });
    adminActivity.append.mockClear();

    const saved = await save({ inventory_quantity: 7 });
    const savedWithNull = await save({
      inventory_quantity: 6,
      expected_updated_at: null,
    });

    expect(saved.inventory_quantity).toBe(7);
    expect(savedWithNull.inventory_quantity).toBe(6);
    expect(stored.now().inventory_quantity).toBe(6);
    expect(adminActivity.append).toHaveBeenCalledTimes(2);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.co',
        action: 'catalog.product.updated',
        entity_type: 'catalog_product',
        entity_id: String(PRODUCT_ID),
        summary: 'Updated catalog product',
      }),
    );
  });
});
