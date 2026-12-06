import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoBrandReadAdapter } from '../brand/brand-read.mongo.adapter';
import { MongoBrandWriteAdapter } from '../brand/brand-write.mongo.adapter';
import { MongoCatalogProductsAdapter } from './catalog-products.mongo.adapter';
import { CatalogService } from './catalog.service';
import type {
  CreateCatalogProductDto,
  UpdateCatalogProductDto,
} from './dto/catalog.dto';
import { FakeCatalogProductStore } from './testing/fake-catalog-product-store';

/**
 * #6464 Part K3: what CatalogService asks CatalogProductsPort for when it
 * writes a product, through the real adapter over the in-memory store. The
 * port's contract pins the writes; this pins the service's side that no
 * catalog route recording reaches: a Brand import approval creates its
 * product inside the approval's own transaction (the session it hands in),
 * and only a create outside a session records its own activity row.
 */

const BRAND = new Types.ObjectId('64640b3d0000000000000a01');
const ADMIN = { userId: 'admin-1', email: 'ops@example.invalid' };

function newProductDto(slug: string): CreateCatalogProductDto {
  return {
    title: 'Jasmine tin',
    slug,
    brand_id: BRAND.toHexString(),
    default_sku: 'JAS-1',
    price_amount: 120,
    currency: 'thb',
    inventory_quantity: 4,
    status: 'draft',
  } as CreateCatalogProductDto;
}

function serviceOver(store: FakeCatalogProductStore) {
  const sessions: unknown[] = [];
  // The brand and slug checks the create runs first, each answering "fine".
  const brandExists = () => {
    const query = {
      session(session: unknown) {
        sessions.push(session);
        return query;
      },
      then<T>(resolve: (value: unknown) => T, reject: (e: unknown) => T) {
        return Promise.resolve({ _id: BRAND }).then(resolve, reject);
      },
    };
    return query;
  };
  const brandModel = {
    exists: jest.fn(brandExists),
    findById: jest.fn(() => ({
      lean: () => ({
        exec: () => Promise.resolve({ _id: BRAND, is_global: true }),
      }),
    })),
  };
  const slugFree = () => {
    const query = {
      session(session: unknown) {
        sessions.push(session);
        return query;
      },
      lean: () => ({ exec: () => Promise.resolve(null) }),
    };
    return query;
  };
  const productModel = { findOne: jest.fn(slugFree) };
  const adminActivity = { append: jest.fn().mockResolvedValue(undefined) };
  // The slug check reads through the products port, still answered by the
  // stand-in above; the writes reach the in-memory store.
  const productsModel = Object.assign(Object.create(store.model) as object, {
    findOne: productModel.findOne,
  });
  const service = new CatalogService(
    {} as never,
    new MongoCatalogProductsAdapter(productsModel as never),
    new MongoBrandReadAdapter(
      brandModel as never,
      undefined as never,
      undefined as never,
      undefined as never,
    ),
    new MongoBrandWriteAdapter(brandModel as never),
    adminActivity as never,
  );
  return { service, adminActivity, sessions };
}

describe('CatalogService product writes through CatalogProductsPort (#6464 Part K3)', () => {
  it('creates an import-approval product inside the session handed in, so it is gone when that transaction aborts', async () => {
    const store = FakeCatalogProductStore.working();
    const { service, adminActivity, sessions } = serviceOver(store);

    const kept = await store.inSession('commit', (session) =>
      service.createProductInSession(
        newProductDto('kept'),
        ADMIN,
        session as never,
      ),
    );
    const gone = await store.inSession('abort', (session) =>
      service.createProductInSession(
        newProductDto('gone'),
        ADMIN,
        session as never,
      ),
    );

    expect(gone).toMatchObject({ slug: 'gone', currency: 'THB' });
    expect(store.stored()).toEqual([kept]);
    // The checks before the write read in the same session.
    expect(sessions).toHaveLength(4);
    // The approval records its own activity; the create inside it does not.
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('creates an admin product outside any transaction and records its activity row', async () => {
    const store = FakeCatalogProductStore.working();
    const { service, adminActivity, sessions } = serviceOver(store);

    const created = await service.createProduct(newProductDto('admin'), ADMIN);

    expect(store.stored()).toEqual([created]);
    expect(sessions).toEqual([]);
    expect(adminActivity.append).toHaveBeenCalledTimes(1);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'catalog.product.created',
        entity_id: String(created._id),
        metadata: expect.objectContaining({ brand_id: BRAND.toHexString() }),
      }),
    );
  });

  it('answers 404 for an update or archive of a product that is not stored, and writes nothing', async () => {
    const store = FakeCatalogProductStore.working();
    const { service, adminActivity } = serviceOver(store);
    const missing = new Types.ObjectId('64640b3d0000000000000c01');

    await expect(
      service.updateProduct(
        missing.toHexString(),
        { title: 'Ghost' } as UpdateCatalogProductDto,
        ADMIN,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.archiveProduct(missing.toHexString(), ADMIN),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(store.stored()).toEqual([]);
    expect(adminActivity.append).not.toHaveBeenCalled();
  });

  it('archives the stored product by its id and answers the row after the write', async () => {
    const store = FakeCatalogProductStore.working();
    const { service, adminActivity } = serviceOver(store);
    const stored = {
      _id: new Types.ObjectId('64640b3d0000000000000d01'),
      title: 'Jasmine tin',
      slug: 'jasmine-tin',
      brand_id: BRAND,
      default_sku: 'JAS-1',
      price_amount: 120,
      currency: 'THB',
      status: 'published',
      updatedAt: new Date('2099-02-01T00:00:00.000Z'),
    };
    const decoy = { ...stored, _id: new Types.ObjectId(), slug: 'decoy' };
    store.insert([decoy, stored]);

    const archived = await service.archiveProduct(
      stored._id.toHexString(),
      ADMIN,
    );

    expect(archived).toMatchObject({
      _id: stored._id,
      status: 'archived',
      updated_by: ADMIN.email,
    });
    expect(store.stored()[0]).toEqual(decoy);
    expect(store.stored()[1]).toEqual(archived);
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'catalog.product.updated',
        entity_id: stored._id.toHexString(),
      }),
    );
  });
});
