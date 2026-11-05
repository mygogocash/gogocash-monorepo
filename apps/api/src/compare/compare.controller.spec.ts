import { NotFoundException } from '@nestjs/common';

import type { ProductAccessGate } from 'src/product-access/product-access-gate';
import { productAccessGateOver } from 'src/test-support/product-access-gate';
import { CompareController } from './compare.controller';
import { CompareService } from './compare.service';

describe('CompareController', () => {
  const rank = jest.fn();
  const admit = jest.fn();
  const controller = new CompareController(
    { rank } as unknown as CompareService,
    { admit } as unknown as ProductAccessGate,
  );

  afterEach(() => {
    delete process.env.COMPARE_ENABLED;
    rank.mockReset();
    admit.mockReset();
  });

  it('returns 404 when COMPARE_ENABLED is not the literal 1', async () => {
    await expect(
      controller.rank({ items: [{ url: 'https://shopee.co.th/p/1' }] }, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(rank).not.toHaveBeenCalled();
    expect(admit).not.toHaveBeenCalled();
  });

  it('returns 404 when the API brake is on but product access is off', async () => {
    process.env.COMPARE_ENABLED = '1';
    admit.mockResolvedValue(null);
    await expect(
      controller.rank({ items: [{ url: 'https://shopee.co.th/p/1' }] }, {}),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(rank).not.toHaveBeenCalled();
  });

  it('ranks when the fail-closed brake is on and access allows the caller', async () => {
    process.env.COMPARE_ENABLED = '1';
    admit.mockResolvedValue({ market: 'TH', signedIn: true });
    rank.mockResolvedValue({ kit_id: 'paste', items: [] });
    await expect(
      controller.rank(
        { items: [{ url: 'https://shopee.co.th/p/1' }] },
        {
          user: { sub: 'user-1' },
        },
      ),
    ).resolves.toEqual({ kit_id: 'paste', items: [] });
    expect(admit).toHaveBeenCalledWith('compare', 'user-1', {
      allowGuestWhenEveryone: true,
      guestCountry: undefined,
    });
    expect(rank).toHaveBeenCalledWith({
      items: [{ url: 'https://shopee.co.th/p/1' }],
      country: 'TH',
      authenticated: true,
    });
  });
});

/**
 * #4921: the country switch (`feature.compare`) holds on the server. A
 * signed-in member is judged by their stored market, whatever the request
 * names; a visitor who is not signed in (let in only under Everyone) by the
 * country on the request, Thailand when none. The gate is real here; only
 * Mongo is faked.
 */
describe('CompareController country switch', () => {
  const TH_MEMBER = '507f1f77bcf86cd7994390c1';
  const VN_MEMBER = '507f1f77bcf86cd7994390c2';
  const items = [{ url: 'https://shopee.co.th/p/1' }];
  const ranked = { kit_id: 'paste', items: [] };

  beforeEach(() => {
    process.env.COMPARE_ENABLED = '1';
  });

  afterEach(() => {
    delete process.env.COMPARE_ENABLED;
  });

  function controllerOver(
    mode: 'everyone' | 'allowlist',
    switches: Record<string, 'live' | 'hidden'>,
  ) {
    const rank = jest.fn().mockResolvedValue(ranked);
    const { gate } = productAccessGateOver({
      modes: { compare: mode },
      grants: { compare: [TH_MEMBER, VN_MEMBER] },
      members: {
        [TH_MEMBER]: { market: 'TH' },
        [VN_MEMBER]: { market: 'VN' },
      },
      // Spend is the opposite way round, so a check of the wrong product shows.
      switches: Object.fromEntries(
        Object.entries(switches).map(([market, compare]) => [
          market,
          { compare, spend: compare === 'live' ? 'hidden' : 'live' },
        ]),
      ),
    });
    const controller = new CompareController(
      { rank } as unknown as CompareService,
      gate,
    );
    return { controller, rank };
  }

  describe.each(['everyone', 'allowlist'] as const)(
    'a signed-in member, %s mode',
    (mode) => {
      it('given Compare off in Vietnam > then a Vietnam member gets 404, even naming Thailand', async () => {
        const { controller, rank } = controllerOver(mode, {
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
        const { controller, rank } = controllerOver(mode, {
          TH: 'live',
          VN: 'hidden',
        });
        await expect(
          controller.rank({ items }, { user: { sub: TH_MEMBER } }),
        ).resolves.toEqual(ranked);
        expect(rank).toHaveBeenCalledWith({
          items,
          country: 'TH',
          authenticated: true,
        });
      });

      it('given a Vietnam member naming Thailand while Compare is off there > then they are ranked for Vietnam, not Thailand (review L2)', async () => {
        const { controller, rank } = controllerOver(mode, {
          TH: 'hidden',
          VN: 'live',
        });
        await expect(
          controller.rank(
            { items, country: 'TH' },
            { user: { sub: VN_MEMBER } },
          ),
        ).resolves.toEqual(ranked);
        expect(rank).toHaveBeenCalledWith({
          items,
          country: 'VN',
          authenticated: true,
        });
      });
    },
  );

  describe('a visitor who is not signed in, Everyone', () => {
    it('given the request names a country with Compare off > then 404', async () => {
      const { controller, rank } = controllerOver('everyone', {
        TH: 'live',
        VN: 'hidden',
      });
      await expect(
        controller.rank({ items, country: 'VN' }, {}),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(rank).not.toHaveBeenCalled();
    });

    it('given the request names a country with Compare on > then it ranks', async () => {
      const { controller, rank } = controllerOver('everyone', {
        TH: 'hidden',
        VN: 'live',
      });
      await expect(
        controller.rank({ items, country: 'vn' }, {}),
      ).resolves.toEqual(ranked);
      // A visitor keeps the country the request names.
      expect(rank).toHaveBeenCalledWith({
        items,
        country: 'vn',
        authenticated: false,
      });
    });

    it('given the request names no country > then it is judged as Thailand', async () => {
      const off = controllerOver('everyone', { TH: 'hidden', VN: 'live' });
      await expect(off.controller.rank({ items }, {})).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(off.rank).not.toHaveBeenCalled();

      const on = controllerOver('everyone', { TH: 'live', VN: 'hidden' });
      await expect(on.controller.rank({ items }, {})).resolves.toEqual(ranked);
    });
  });
});
