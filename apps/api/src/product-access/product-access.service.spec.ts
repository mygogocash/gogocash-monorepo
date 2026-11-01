import { Types } from 'mongoose';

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

describe('ProductAccessService.memberCountry (#4921)', () => {
  function serviceWithUser(row: Record<string, unknown> | null) {
    const findById = jest.fn(() => ({
      select: () => ({ lean: async () => row }),
    }));
    const service = new ProductAccessService(
      {} as never,
      {} as never,
      { findById } as never,
    );
    return { service, findById };
  }

  it('returns the stored country', async () => {
    const { service, findById } = serviceWithUser({ _id: USER, country: 'VN' });
    await expect(service.memberCountry(USER)).resolves.toBe('VN');
    expect(findById).toHaveBeenCalledWith(USER);
  });

  it('returns null when the member has no country stored, or no row', async () => {
    await expect(
      serviceWithUser({ _id: USER }).service.memberCountry(USER),
    ).resolves.toBeNull();
    await expect(
      serviceWithUser({ _id: USER, country: '  ' }).service.memberCountry(USER),
    ).resolves.toBeNull();
    await expect(
      serviceWithUser(null).service.memberCountry(USER),
    ).resolves.toBeNull();
  });

  it('does not query for a subject that is not a user id', async () => {
    const { service, findById } = serviceWithUser({ country: 'VN' });
    await expect(service.memberCountry('not-an-id')).resolves.toBeNull();
    expect(findById).not.toHaveBeenCalled();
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
    accessModel as never,
    grantModel as never,
    userModel as never,
  );
}
