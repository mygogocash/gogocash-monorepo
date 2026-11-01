import {
  type MerchantOrderClaimMigrationDatabase,
  migrateMerchantOrderClaims,
} from './merchant-order-claim.migration';

function matchesFilter(
  row: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    if (field === '$or' && Array.isArray(condition)) {
      return condition.some((clause) =>
        matchesFilter(row, clause as Record<string, unknown>),
      );
    }
    const value = row[field];
    if (!condition || typeof condition !== 'object') {
      return value === condition;
    }
    const operators = condition as {
      $in?: unknown[];
      $type?: string;
      $ne?: unknown;
    };
    if (
      operators.$in &&
      !operators.$in.some((candidate) =>
        candidate instanceof RegExp
          ? candidate.test(String(value ?? ''))
          : String(candidate) === String(value),
      )
    ) {
      return false;
    }
    if (operators.$type === 'string' && typeof value !== 'string') return false;
    if (operators.$ne !== undefined && value === operators.$ne) return false;
    return true;
  });
}

function database(conversions: Record<string, unknown>[], claims = new Map()) {
  const find = (rows: Record<string, unknown>[]) =>
    jest.fn((filter: Record<string, unknown>) => ({
      toArray: async () => rows.filter((row) => matchesFilter(row, filter)),
    }));
  const conversionFind = find(conversions);
  const updateOne = jest.fn(
    async (filter: Record<string, unknown>, update: Record<string, any>) => {
      if (!claims.has(filter._id)) {
        claims.set(
          filter._id,
          update.$setOnInsert.canonical_identity as string,
        );
      }
    },
  );
  return {
    db: {
      collection: (name: string) =>
        name === 'conversions'
          ? { find: conversionFind, updateOne: jest.fn() }
          : {
              find: (filter: Record<string, unknown>) =>
                find(
                  [...claims.entries()].map(([claimId, owner]) => ({
                    _id: claimId,
                    canonical_identity: owner,
                  })),
                )(filter),
              updateOne,
            },
    } as unknown as MerchantOrderClaimMigrationDatabase,
    claims,
    conversionFind,
    updateOne,
  };
}

const base = {
  source: 'involve',
  provider_account: 'default',
  merchant_id: 77,
  offer_name: 'Merchant',
  conversion_status: 'approved',
};

describe('merchant order claim migration', () => {
  it('includes padded and mixed-case pending/approved/paid rows but excludes non-payable statuses', async () => {
    const statuses = [
      'pending',
      '  PENDING  ',
      'Approved',
      '  PAID  ',
      'rejected',
      'unapproved',
    ];
    const fixture = database(
      statuses.map((conversion_status, index) => ({
        ...base,
        _id: `row-${index}`,
        conversion_id: index + 1,
        provider_conversion_id: `provider-${index}`,
        adv_sub2: `ORDER-${index}`,
        conversion_status,
      })),
    );

    await expect(
      migrateMerchantOrderClaims(fixture.db, { apply: false }),
    ).resolves.toMatchObject({
      applicableConversions: 4,
      canonicalClaims: 4,
    });
    const filter = fixture.conversionFind.mock.calls[0][0] as {
      conversion_status: { $in: RegExp[] };
    };
    expect(filter.conversion_status.$in.length).toBeGreaterThanOrEqual(3);
    expect(
      filter.conversion_status.$in.every(
        (pattern) => pattern instanceof RegExp,
      ),
    ).toBe(true);
    expect(
      filter.conversion_status.$in.some((pattern) => pattern.test('  PAID  ')),
    ).toBe(true);
    expect(
      filter.conversion_status.$in.some((pattern) =>
        pattern.test('  PENDING  '),
      ),
    ).toBe(true);
    expect(
      filter.conversion_status.$in.some((pattern) =>
        pattern.test('unapproved'),
      ),
    ).toBe(false);
  });

  it('normalizes historical whitespace and compatibility forms to one claim', async () => {
    const fixture = database([
      {
        ...base,
        _id: 'row-1',
        conversion_id: 1,
        provider_conversion_id: 'provider-1',
        adv_sub2: '  ORDER-9  ',
      },
      {
        ...base,
        _id: 'row-2',
        conversion_id: 1,
        provider_conversion_id: 'provider-1',
        adv_sub2: '\u3000ORDER-9\u3000',
      },
    ]);

    const dry = await migrateMerchantOrderClaims(fixture.db, { apply: false });
    expect(dry).toMatchObject({
      ready: false,
      applicableConversions: 2,
      canonicalClaims: 1,
      missingClaims: 1,
      conflicts: [],
    });

    await expect(
      migrateMerchantOrderClaims(fixture.db, { apply: true }),
    ).resolves.toMatchObject({ ready: true, canonicalClaims: 1 });
    expect(fixture.updateOne).toHaveBeenCalledTimes(1);
    expect(fixture.claims.size).toBe(1);
  });

  it('blocks two payable identities claiming one normalized merchant order', async () => {
    const fixture = database([
      {
        ...base,
        _id: 'row-1',
        conversion_id: 1,
        provider_conversion_id: 'provider-1',
        adv_sub2: 'ORDER-9',
      },
      {
        ...base,
        _id: 'row-2',
        conversion_id: 2,
        provider_conversion_id: 'provider-2',
        adv_sub2: '\u3000ORDER-9 ',
      },
    ]);

    const dry = await migrateMerchantOrderClaims(fixture.db, { apply: false });
    expect(dry.conflicts).toHaveLength(1);
    await expect(
      migrateMerchantOrderClaims(fixture.db, { apply: true }),
    ).rejects.toThrow(/manual adjudication/i);
    expect(fixture.updateOne).not.toHaveBeenCalled();
  });

  /**
   * #3093 — Shopee TH stores the product name in adv_sub2 and the order in
   * adv_sub1. Before the fix this audit read two customers who bought the same
   * product as one order owned twice, and refused to attest readiness.
   */
  it('reads the Shopee order from adv_sub1, so a shared product name is not a conflict', async () => {
    const shopee = {
      ...base,
      merchant_id: 5031,
      offer_name: 'Shopee TH - CPS',
      adv_sub2: 'Popular phone case',
    };
    const fixture = database([
      {
        ...shopee,
        _id: 'row-1',
        conversion_id: 1,
        provider_conversion_id: '742855124',
        adv_sub1: '11100001 | 260224GR68U4U3',
      },
      {
        ...shopee,
        _id: 'row-2',
        conversion_id: 2,
        provider_conversion_id: '755367943',
        adv_sub1: '11100002 | 260301KX11B2C9',
      },
      {
        // A second line of the first order.
        ...shopee,
        _id: 'row-3',
        conversion_id: 3,
        provider_conversion_id: '742855125',
        adv_sub1: '11100001 | 260224GR68U4U3',
      },
    ]);

    await expect(
      migrateMerchantOrderClaims(fixture.db, { apply: false }),
    ).resolves.toMatchObject({
      applicableConversions: 3,
      canonicalClaims: 3,
      conflicts: [],
    });
    // The fake declares only the filter; the migration also passes options.
    const [filter, options] = fixture.conversionFind.mock
      .calls[0] as unknown as [
      Record<string, unknown>,
      { projection: Record<string, number> },
    ];
    // Real Mongo drops unprojected fields; without these the resolver would
    // fall back to adv_sub2 and the audit would lie.
    for (const field of [
      'adv_sub1',
      'adv_sub2',
      'adv_sub3',
      'adv_sub4',
      'adv_sub5',
    ]) {
      expect(options.projection[field]).toBe(1);
    }
    expect(filter.$or).toEqual(
      expect.arrayContaining([{ adv_sub1: { $type: 'string', $ne: '' } }]),
    );
  });

  it('still blocks two identities claiming one Trip.com booking', async () => {
    const trip = {
      ...base,
      merchant_id: 103949,
      offer_name: 'Trip.com - CPS',
    };
    const fixture = database([
      {
        ...trip,
        _id: 'row-1',
        conversion_id: 1,
        provider_conversion_id: '782778421',
        adv_sub1: '1128471234567',
        adv_sub2: 'FlightInternate',
      },
      {
        ...trip,
        _id: 'row-2',
        provider_account: 'default',
        conversion_id: -2,
        provider_conversion_id: 'admin-order:def',
        adv_sub2: '1128471234567',
      },
    ]);

    const dry = await migrateMerchantOrderClaims(fixture.db, { apply: false });
    expect(dry.conflicts).toHaveLength(1);
  });

  it('excludes synthetic reward labels from merchant order claims', async () => {
    const fixture = database([
      {
        ...base,
        _id: 'reward',
        conversion_id: 3,
        adv_sub2: 'Quest winner',
        quest_synthetic_reward: true,
      },
    ]);
    await expect(
      migrateMerchantOrderClaims(fixture.db, { apply: false }),
    ).resolves.toMatchObject({ ready: true, canonicalClaims: 0 });
  });

  /**
   * #4952 — scoped dry-run / apply for the three line-item programmes before
   * task-v2 or a named Involve account goes live for them. Sibling lines with
   * different products each need their own missing v2 claim; a non-line
   * merchant stays out of the pass.
   */
  it('scoped line-item dry-run reports missing line claims, then apply fills only those programmes', async () => {
    const lotus = {
      ...base,
      merchant_id: 103606,
      offer_name: "Lotus's TH - CPS",
      adv_sub2: '123a45b67c890d123456ef7g8901h2',
    };
    const fixture = database([
      {
        ...lotus,
        _id: 'lotus-1',
        conversion_id: 880000001,
        provider_conversion_id: '880000001',
        adv_sub3: '12345678',
      },
      {
        ...lotus,
        _id: 'lotus-2',
        conversion_id: 880000002,
        provider_conversion_id: '880000002',
        adv_sub3: '23456789',
      },
      {
        // Whole-order merchant: must stay out of the scoped pass.
        ...base,
        _id: 'other',
        conversion_id: 99,
        provider_conversion_id: 'provider-99',
        merchant_id: 77,
        adv_sub2: 'ORDER-OTHER-99',
      },
    ]);

    const dry = await migrateMerchantOrderClaims(fixture.db, {
      apply: false,
      lineItemProgrammesOnly: true,
    });
    expect(dry).toMatchObject({
      ready: false,
      scope: 'line_item_programmes',
      applicableConversions: 2,
      canonicalClaims: 2,
      missingClaims: 2,
      conflicts: [],
    });
    const [filter] = fixture.conversionFind.mock.calls[0] as unknown as [
      Record<string, unknown>,
    ];
    expect(filter.merchant_id).toEqual({
      $in: expect.arrayContaining([103606, 103889, 103962]),
    });

    await expect(
      migrateMerchantOrderClaims(fixture.db, {
        apply: true,
        lineItemProgrammesOnly: true,
      }),
    ).resolves.toMatchObject({
      ready: true,
      scope: 'line_item_programmes',
      canonicalClaims: 2,
      missingClaims: 0,
    });
    expect(fixture.updateOne).toHaveBeenCalledTimes(2);
    expect(fixture.claims.size).toBe(2);

    await expect(
      migrateMerchantOrderClaims(fixture.db, {
        apply: false,
        lineItemProgrammesOnly: true,
      }),
    ).resolves.toMatchObject({
      ready: true,
      missingClaims: 0,
      canonicalClaims: 2,
    });
  });

  it('scoped line-item dry-run skips a line-item merchant row that falls back to a whole-order claim', async () => {
    const fixture = database([
      {
        ...base,
        _id: 'lotus-product-name',
        merchant_id: 103606,
        offer_name: "Lotus's TH - CPS",
        conversion_id: 880000010,
        provider_conversion_id: '880000010',
        // Not order-shaped → fence skipped entirely by merchantOrderClaim.
        adv_sub2: 'Fresh milk 2L',
        adv_sub3: '12345678',
      },
    ]);

    await expect(
      migrateMerchantOrderClaims(fixture.db, {
        apply: false,
        lineItemProgrammesOnly: true,
      }),
    ).resolves.toMatchObject({
      ready: true,
      scope: 'line_item_programmes',
      canonicalClaims: 0,
      missingClaims: 0,
    });
  });
});
