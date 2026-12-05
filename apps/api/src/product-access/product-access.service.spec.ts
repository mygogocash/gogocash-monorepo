import { Types } from 'mongoose';

import { MongoProductAccessAdapter } from './product-access.mongo.adapter';
import { ProductAccessService } from './product-access.service';

const USER = '507f1f77bcf86cd799439011';

describe('ProductAccessService.me', () => {
  afterEach(() => {
    delete process.env.COMPARE_ENABLED;
  });

  it('denies guests and members when no rows exist (off)', async () => {
    const service = makeService({ modes: {}, grants: [] });
    await expect(service.me(USER)).resolves.toEqual({
      spend: false,
      compare: false,
    });
    await expect(service.me(null)).resolves.toEqual({
      spend: false,
      compare: false,
    });
  });

  it('allowlist empty denies; grant admits; everyone admits guests on Compare only', async () => {
    const service = makeService({
      modes: { spend: 'allowlist', compare: 'everyone' },
      grants: [],
    });
    await expect(service.me(USER)).resolves.toEqual({
      spend: false,
      compare: true,
    });
    await expect(service.me(null)).resolves.toEqual({
      spend: false,
      compare: true,
    });

    const granted = makeService({
      modes: { spend: 'allowlist', compare: 'allowlist' },
      grants: [
        { product: 'spend', user_id: USER },
        { product: 'compare', user_id: USER },
      ],
    });
    await expect(granted.me(USER)).resolves.toEqual({
      spend: true,
      compare: true,
    });
    await expect(granted.me(null)).resolves.toEqual({
      spend: false,
      compare: false,
    });
  });
});

function makeService(seed: {
  modes: Record<string, string>;
  grants: Array<{ product: string; user_id: string }>;
}): ProductAccessService {
  const accessModel = {
    findOne: jest.fn(({ product }: { product: string }) => ({
      lean: async () =>
        seed.modes[product] ? { product, mode: seed.modes[product] } : null,
    })),
    countDocuments: jest.fn(),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(),
    create: jest.fn(),
    createIndexes: jest.fn(),
  };
  const grantModel = {
    find: jest.fn(({ product }: { product: string }) => ({
      select: () => ({
        lean: async () =>
          seed.grants
            .filter((row) => row.product === product)
            .map((row) => ({ user_id: new Types.ObjectId(row.user_id) })),
      }),
      sort: () => ({
        limit: () => ({
          lean: async () =>
            seed.grants.filter((row) => row.product === product),
        }),
      }),
    })),
    countDocuments: jest.fn(
      async ({ product }: { product: string }) =>
        seed.grants.filter((row) => row.product === product).length,
    ),
    updateOne: jest.fn(),
    deleteOne: jest.fn(),
    deleteMany: jest.fn(),
    createIndexes: jest.fn(),
  };
  const userModel = {
    find: jest.fn(() => ({
      select: () => ({ lean: async () => [] }),
    })),
    exists: jest.fn(),
  };
  return new ProductAccessService(
    new MongoProductAccessAdapter(
      accessModel as never,
      grantModel as never,
      userModel as never,
    ),
  );
}
