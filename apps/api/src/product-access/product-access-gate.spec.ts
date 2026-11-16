import {
  productAccessGateOver,
  type ProductAccessGateSeed,
} from '../test-support/product-access-gate';

/**
 * #4921: product access says who, the country's app menu switch
 * (`feature.spend` / `feature.compare`) says where, and the server holds both.
 * The gate is real here, over the real access service and the real app menu
 * resolution; only Mongo is faked.
 */
const TH_MEMBER = '507f1f77bcf86cd7994390a1';
const VN_MEMBER = '507f1f77bcf86cd7994390a2';
const NO_MARKET_MEMBER = '507f1f77bcf86cd7994390a3';
const NULL_MARKET_MEMBER = '507f1f77bcf86cd7994390a4';
const GONE_MEMBER = '507f1f77bcf86cd7994390a5';
const ODD_MARKET_MEMBER = '507f1f77bcf86cd7994390a6';

const MEMBERS: NonNullable<ProductAccessGateSeed['members']> = {
  [TH_MEMBER]: { market: 'TH', country: 'TH' },
  // `country` is the dial-code country; the switch follows `market`, as the
  // app's session does.
  [VN_MEMBER]: { market: 'VN', country: 'TH' },
  [NO_MARKET_MEMBER]: {},
  [NULL_MARKET_MEMBER]: { market: null },
};
const LISTED = [TH_MEMBER, VN_MEMBER, NO_MARKET_MEMBER, NULL_MARKET_MEMBER];

function gateFor(
  mode: 'everyone' | 'allowlist',
  switches: ProductAccessGateSeed['switches'],
  members = MEMBERS,
) {
  return productAccessGateOver({
    modes: { spend: mode, compare: mode },
    // On the list, so only the country decides in Allowlist mode.
    grants: {
      spend: [...LISTED, ODD_MARKET_MEMBER],
      compare: [...LISTED, ODD_MARKET_MEMBER],
    },
    members,
    switches,
  });
}

describe.each(['everyone', 'allowlist'] as const)(
  'ProductAccessGate, a signed-in member, %s mode',
  (mode) => {
    it('given GoGoSpend off in Vietnam > then a Vietnam member is refused', async () => {
      const { gate } = gateFor(mode, {
        TH: { spend: 'live' },
        VN: { spend: 'hidden', compare: 'live' },
      });
      await expect(gate.allows('spend', VN_MEMBER)).resolves.toBe(false);
    });

    it('given no GoGoSpend switch recorded for Vietnam > then a Vietnam member is refused', async () => {
      const { gate } = gateFor(mode, { TH: { spend: 'live' } });
      await expect(gate.allows('spend', VN_MEMBER)).resolves.toBe(false);
    });

    it('given GoGoSpend on in Thailand > then a Thailand member is let in', async () => {
      const { gate } = gateFor(mode, {
        TH: { spend: 'live' },
        VN: { spend: 'hidden' },
      });
      await expect(gate.allows('spend', TH_MEMBER)).resolves.toBe(true);
    });

    it('given GoGoSpend on in Vietnam > then a Vietnam member is let in', async () => {
      const { gate } = gateFor(mode, {
        TH: { spend: 'hidden' },
        VN: { spend: 'live' },
      });
      await expect(gate.allows('spend', VN_MEMBER)).resolves.toBe(true);
    });

    it.each([
      ['no market field', NO_MARKET_MEMBER],
      ['a null market', NULL_MARKET_MEMBER],
    ])(
      'given a member with %s > then they are judged as Thailand',
      async (_label, member) => {
        const on = gateFor(mode, {
          TH: { spend: 'live' },
          VN: { spend: 'hidden' },
        });
        await expect(on.gate.allows('spend', member)).resolves.toBe(true);

        const off = gateFor(mode, {
          TH: { spend: 'hidden' },
          VN: { spend: 'live' },
        });
        await expect(off.gate.allows('spend', member)).resolves.toBe(false);
      },
    );

    it.each([
      ['blank', ''],
      ['a country name', 'Thailand'],
      ['not a string', 7],
    ])(
      'given a stored market that is %s > then it is refused, not read as Thailand',
      async (_label, market) => {
        const { gate } = gateFor(
          mode,
          { TH: { spend: 'live' } },
          { ...MEMBERS, [ODD_MARKET_MEMBER]: { market } },
        );
        await expect(gate.allows('spend', ODD_MARKET_MEMBER)).resolves.toBe(
          false,
        );
      },
    );

    it('given a member whose record is gone > then they are refused', async () => {
      const { gate } = productAccessGateOver({
        modes: { spend: mode },
        grants: { spend: [GONE_MEMBER] },
        members: MEMBERS,
        switches: { TH: { spend: 'live' } },
      });
      await expect(gate.allows('spend', GONE_MEMBER)).resolves.toBe(false);
    });

    it('given a Compare request naming Thailand > then a Vietnam member is still judged by Vietnam', async () => {
      const { gate } = gateFor(mode, {
        TH: { compare: 'live' },
        VN: { compare: 'hidden' },
      });
      await expect(
        gate.allows('compare', VN_MEMBER, {
          allowGuestWhenEveryone: true,
          guestCountry: 'TH',
        }),
      ).resolves.toBe(false);
    });

    it('given each product its own switch > then each is judged by its own', async () => {
      const { gate } = gateFor(mode, {
        VN: { spend: 'hidden', compare: 'live' },
      });
      await expect(gate.allows('spend', VN_MEMBER)).resolves.toBe(false);
      await expect(gate.allows('compare', VN_MEMBER)).resolves.toBe(true);
    });
  },
);

describe('ProductAccessGate, the who-lock still holds', () => {
  it('given Off > then a member in a country with the product on is refused', async () => {
    const { gate } = productAccessGateOver({
      modes: { spend: 'off' },
      grants: { spend: [TH_MEMBER] },
      members: MEMBERS,
      switches: { TH: { spend: 'live' } },
    });
    await expect(gate.allows('spend', TH_MEMBER)).resolves.toBe(false);
  });

  it('given Allowlist > then a member not on the list is refused where the product is on', async () => {
    const { gate } = productAccessGateOver({
      modes: { spend: 'allowlist' },
      grants: { spend: [VN_MEMBER] },
      members: MEMBERS,
      switches: { TH: { spend: 'live' } },
    });
    await expect(gate.allows('spend', TH_MEMBER)).resolves.toBe(false);
  });

  it('given a subject that is not a user id > then it is refused without reading users', async () => {
    const { gate, userReads } = productAccessGateOver({
      modes: { spend: 'everyone' },
      members: MEMBERS,
      switches: { TH: { spend: 'live' } },
    });
    await expect(gate.allows('spend', 'not-a-user-id')).resolves.toBe(false);
    expect(userReads).toEqual([]);
  });

  it('given GoGoSpend on Everyone > then a visitor who is not signed in is still refused', async () => {
    const { gate } = productAccessGateOver({
      modes: { spend: 'everyone' },
      switches: { TH: { spend: 'live' } },
    });
    await expect(
      gate.allows('spend', null, { guestCountry: 'TH' }),
    ).resolves.toBe(false);
  });
});

describe('ProductAccessGate, a GoGoCompare visitor who is not signed in', () => {
  const guest = { allowGuestWhenEveryone: true } as const;

  it('given the request names a country with Compare off > then refused', async () => {
    const { gate } = productAccessGateOver({
      modes: { compare: 'everyone' },
      switches: { TH: { compare: 'live' }, VN: { compare: 'hidden' } },
    });
    await expect(
      gate.allows('compare', null, { ...guest, guestCountry: 'vn' }),
    ).resolves.toBe(false);
  });

  it('given the request names a country with Compare on > then let in', async () => {
    const { gate } = productAccessGateOver({
      modes: { compare: 'everyone' },
      switches: { TH: { compare: 'hidden' }, VN: { compare: 'live' } },
    });
    await expect(
      gate.allows('compare', null, { ...guest, guestCountry: 'VN' }),
    ).resolves.toBe(true);
  });

  it.each([
    ['no country', undefined],
    ['a blank country', '  '],
  ])(
    'given the request names %s > then it is judged as Thailand',
    async (_label, guestCountry) => {
      const on = productAccessGateOver({
        modes: { compare: 'everyone' },
        switches: { TH: { compare: 'live' }, VN: { compare: 'hidden' } },
      });
      await expect(
        on.gate.allows('compare', undefined, { ...guest, guestCountry }),
      ).resolves.toBe(true);

      const off = productAccessGateOver({
        modes: { compare: 'everyone' },
        switches: { TH: { compare: 'hidden' }, VN: { compare: 'live' } },
      });
      await expect(
        off.gate.allows('compare', undefined, { ...guest, guestCountry }),
      ).resolves.toBe(false);
    },
  );

  it('given Allowlist > then a visitor is refused even where Compare is on', async () => {
    const { gate } = productAccessGateOver({
      modes: { compare: 'allowlist' },
      switches: { TH: { compare: 'live' } },
    });
    await expect(
      gate.allows('compare', null, { ...guest, guestCountry: 'TH' }),
    ).resolves.toBe(false);
  });
});

describe('ProductAccessGate fails closed', () => {
  it.each([
    ['the switches', { switches: new Error('mongo down') }],
    ["the member's market", { members: new Error('mongo down') }],
  ])(
    'given %s cannot be read > then the check throws, it never lets in',
    async (_label, failing) => {
      const { gate } = productAccessGateOver({
        modes: { spend: 'everyone' },
        members: MEMBERS,
        switches: { TH: { spend: 'live' } },
        failing,
      });
      await expect(gate.allows('spend', TH_MEMBER)).rejects.toThrow(
        'mongo down',
      );
    },
  );
});

describe('ProductAccessGate.admit names the country the caller was let in for (review L2)', () => {
  it('given a signed-in member > then their stored market, as a member', async () => {
    const { gate } = gateFor('everyone', { VN: { compare: 'live' } });
    await expect(
      gate.admit('compare', VN_MEMBER, {
        allowGuestWhenEveryone: true,
        guestCountry: 'TH',
      }),
    ).resolves.toEqual({ market: 'VN', signedIn: true });
  });

  it('given a member with no market > then Thailand, as a member', async () => {
    const { gate } = gateFor('everyone', { TH: { spend: 'live' } });
    await expect(gate.admit('spend', NO_MARKET_MEMBER)).resolves.toEqual({
      market: 'TH',
      signedIn: true,
    });
  });

  it('given a visitor > then the request country in capitals, as a visitor', async () => {
    const { gate } = productAccessGateOver({
      modes: { compare: 'everyone' },
      switches: { VN: { compare: 'live' } },
    });
    await expect(
      gate.admit('compare', null, {
        allowGuestWhenEveryone: true,
        guestCountry: 'vn',
      }),
    ).resolves.toEqual({ market: 'VN', signedIn: false });
  });

  it('given a refusal > then null', async () => {
    const { gate } = gateFor('everyone', { VN: { spend: 'hidden' } });
    await expect(gate.admit('spend', VN_MEMBER)).resolves.toBeNull();
  });
});

describe('ProductAccessGate reads (review L3)', () => {
  it('reads the member market through UserReadPort', async () => {
    const findMarketById = jest.fn().mockResolvedValue({ market: 'TH' });
    const { gate } = productAccessGateOver({
      modes: { spend: 'everyone' },
      switches: { TH: { spend: 'live' } },
      users: {
        existsById: jest.fn(),
        findMarketById,
        findEmailVerifiedById: jest.fn(),
      } as never,
    });

    await expect(gate.allows('spend', TH_MEMBER)).resolves.toBe(true);
    expect(findMarketById).toHaveBeenCalledTimes(1);
    expect(findMarketById).toHaveBeenCalledWith(TH_MEMBER);
  });

  it('bounds the member read and the switches read at 2 s each, one read apiece', async () => {
    const { gate, bounds, userReads, switchReads } = gateFor('everyone', {
      TH: { spend: 'live' },
    });
    await expect(gate.allows('spend', TH_MEMBER)).resolves.toBe(true);
    expect(bounds).toEqual({ members: [2_000], switches: [2_000] });
    expect(userReads).toEqual([TH_MEMBER]);
    expect(switchReads()).toBe(1);
  });

  it('given product access refuses > then neither the member nor the switches is read', async () => {
    const { gate, userReads, switchReads } = productAccessGateOver({
      modes: { spend: 'off' },
      members: MEMBERS,
      switches: { TH: { spend: 'live' } },
    });
    await expect(gate.allows('spend', TH_MEMBER)).resolves.toBe(false);
    expect(userReads).toEqual([]);
    expect(switchReads()).toBe(0);
  });

  const timedOut = () =>
    Object.assign(new Error('operation exceeded time limit'), {
      name: 'MongoServerError',
      code: 50,
      codeName: 'MaxTimeMSExpired',
    });

  it.each([
    ['the member read', { members: timedOut() }],
    ['the switches read', { switches: timedOut() }],
  ])(
    'given %s times out > then the check throws, it never lets in',
    async (_label, failing) => {
      const { gate } = productAccessGateOver({
        modes: { spend: 'everyone' },
        members: MEMBERS,
        switches: { TH: { spend: 'live' } },
        failing,
      });
      await expect(gate.allows('spend', TH_MEMBER)).rejects.toMatchObject({
        codeName: 'MaxTimeMSExpired',
      });
    },
  );
});
