import { NotFoundException } from '@nestjs/common';

import { resolveAppChrome, type AppChromeRowLike } from '@gogocash/contracts';

import type { AppChromeService } from 'src/app-chrome/app-chrome.service';
import { ProductAccessService } from 'src/product-access/product-access.service';
import { CompareController } from './compare.controller';
import { CompareService } from './compare.service';

describe('CompareController', () => {
  const rank = jest.fn();
  const canUse = jest.fn();
  const controller = new CompareController(
    { rank } as unknown as CompareService,
    {
      canUse,
      memberCountry: jest.fn().mockResolvedValue('TH'),
    } as unknown as ProductAccessService,
    compareSwitches({ TH: 'live' }),
  );

  afterEach(() => {
    delete process.env.COMPARE_ENABLED;
    rank.mockReset();
    canUse.mockReset();
  });

  it('returns 404 when COMPARE_ENABLED is not the literal 1', async () => {
    await expect(
      controller.rank({ items: [{ url: 'https://shopee.co.th/p/1' }] }, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(rank).not.toHaveBeenCalled();
    expect(canUse).not.toHaveBeenCalled();
  });

  it('returns 404 when the API brake is on but product access is off', async () => {
    process.env.COMPARE_ENABLED = '1';
    canUse.mockResolvedValue(false);
    await expect(
      controller.rank({ items: [{ url: 'https://shopee.co.th/p/1' }] }, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(rank).not.toHaveBeenCalled();
  });

  it('ranks when the fail-closed brake is on and access allows the caller', async () => {
    process.env.COMPARE_ENABLED = '1';
    canUse.mockResolvedValue(true);
    rank.mockResolvedValue({ kit_id: 'paste', items: [] });
    await expect(
      controller.rank(
        { items: [{ url: 'https://shopee.co.th/p/1' }] },
        {
          user: { sub: 'user-1' },
        },
      ),
    ).resolves.toEqual({ kit_id: 'paste', items: [] });
    expect(canUse).toHaveBeenCalledWith('compare', 'user-1', {
      allowGuestWhenEveryone: true,
    });
    expect(rank).toHaveBeenCalledWith({
      items: [{ url: 'https://shopee.co.th/p/1' }],
      country: undefined,
      authenticated: true,
    });
  });
});

/**
 * #4921 — the per-country switch (`feature.compare`) is enforced on the
 * server. A signed-in member is judged by their stored country; a visitor
 * (let in only under Everyone) by the country on the request. Thailand when
 * none. Product access and the switch are real; only Mongo is faked.
 */
describe('CompareController country switch', () => {
  const TH_MEMBER = '507f1f77bcf86cd7994390b1';
  const VN_MEMBER = '507f1f77bcf86cd7994390b2';
  const NO_COUNTRY_MEMBER = '507f1f77bcf86cd7994390b3';
  const users = {
    [TH_MEMBER]: 'TH',
    [VN_MEMBER]: 'VN',
    [NO_COUNTRY_MEMBER]: undefined,
  };
  const items = [{ url: 'https://shopee.co.th/p/1' }];

  beforeEach(() => {
    process.env.COMPARE_ENABLED = '1';
  });

  afterEach(() => {
    delete process.env.COMPARE_ENABLED;
  });

  function controllerFor(
    mode: 'everyone' | 'allowlist',
    switches: Record<string, 'live' | 'hidden'>,
  ) {
    const rank = jest.fn().mockResolvedValue({ kit_id: 'paste', items: [] });
    const controller = new CompareController(
      { rank } as unknown as CompareService,
      productAccessOver({
        mode,
        // Allowlist mode grants every member, so only the country decides.
        grants: mode === 'allowlist' ? Object.keys(users) : [],
        users,
      }),
      compareSwitches(switches),
    );
    return { controller, rank };
  }

  describe.each(['everyone', 'allowlist'] as const)(
    'signed-in member in %s mode',
    (mode) => {
      it('given Compare off in Vietnam > then a Vietnam member gets 404, even naming Thailand in the request', async () => {
        const { controller, rank } = controllerFor(mode, {
          TH: 'live',
          VN: 'hidden',
        });
        await expect(
          controller.rank(
            { items, country: 'TH' },
            { user: { sub: VN_MEMBER } },
          ),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(rank).not.toHaveBeenCalled();
      });

      it('given Compare on in Thailand > then a Thailand member still ranks', async () => {
        const { controller, rank } = controllerFor(mode, {
          TH: 'live',
          VN: 'hidden',
        });
        await expect(
          controller.rank({ items }, { user: { sub: TH_MEMBER } }),
        ).resolves.toEqual({ kit_id: 'paste', items: [] });
        expect(rank).toHaveBeenCalledTimes(1);
      });

      it('given a member with no country stored > then they are judged as Thailand', async () => {
        const on = controllerFor(mode, { TH: 'live', VN: 'hidden' });
        await expect(
          on.controller.rank(
            { items, country: 'VN' },
            { user: { sub: NO_COUNTRY_MEMBER } },
          ),
        ).resolves.toEqual({ kit_id: 'paste', items: [] });

        const off = controllerFor(mode, { TH: 'hidden', VN: 'live' });
        await expect(
          off.controller.rank(
            { items, country: 'VN' },
            { user: { sub: NO_COUNTRY_MEMBER } },
          ),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(off.rank).not.toHaveBeenCalled();
      });
    },
  );

  describe('signed-out visitor under Everyone', () => {
    it('given the request names a country with Compare off > then 404', async () => {
      const { controller, rank } = controllerFor('everyone', {
        TH: 'live',
        VN: 'hidden',
      });
      await expect(
        controller.rank({ items, country: 'vn' }, {}),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(rank).not.toHaveBeenCalled();
    });

    it('given the request names a country with Compare on > then it ranks', async () => {
      const { controller, rank } = controllerFor('everyone', {
        TH: 'hidden',
        VN: 'live',
      });
      await expect(
        controller.rank({ items, country: 'VN' }, {}),
      ).resolves.toEqual({ kit_id: 'paste', items: [] });
      expect(rank).toHaveBeenCalledTimes(1);
    });

    it('given the request names no country > then it is judged as Thailand', async () => {
      const on = controllerFor('everyone', { TH: 'live', VN: 'hidden' });
      await expect(on.controller.rank({ items }, {})).resolves.toEqual({
        kit_id: 'paste',
        items: [],
      });

      const off = controllerFor('everyone', { TH: 'hidden', VN: 'live' });
      await expect(off.controller.rank({ items }, {})).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(off.rank).not.toHaveBeenCalled();
    });
  });
});

/** Real ProductAccessService over in-memory rows: mode, grants, user countries. */
function productAccessOver(seed: {
  mode: string;
  grants: string[];
  users: Record<string, string | undefined>;
}): ProductAccessService {
  const accessModel = {
    findOne: ({ product }: { product: string }) => ({
      lean: async () => ({ product, mode: seed.mode }),
    }),
  };
  const grantModel = {
    find: () => ({
      select: () => ({
        lean: async () => seed.grants.map((user_id) => ({ user_id })),
      }),
    }),
  };
  const userModel = {
    findById: (id: string) => ({
      select: () => ({
        lean: async () =>
          id in seed.users
            ? {
                _id: id,
                ...(seed.users[id] ? { country: seed.users[id] } : {}),
              }
            : null,
      }),
    }),
  };
  return new ProductAccessService(
    accessModel as never,
    grantModel as never,
    userModel as never,
  );
}

/** The per-country switch as `AppChromeService.getPublicChrome` resolves it. */
function compareSwitches(
  switches: Record<string, 'live' | 'hidden'>,
): AppChromeService {
  const rows: AppChromeRowLike[] = Object.entries(switches).map(
    ([market, destination]) => ({
      market,
      slot: 'feature.compare',
      destination,
    }),
  );
  return {
    getPublicChrome: async (market?: string) => ({
      ...resolveAppChrome(rows, market),
      market: market ?? null,
    }),
  } as unknown as AppChromeService;
}
