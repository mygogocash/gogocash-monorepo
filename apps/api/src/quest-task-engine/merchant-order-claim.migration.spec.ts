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
      $gt?: number;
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
    if (operators.$type === 'number' && typeof value !== 'number') return false;
    if (operators.$ne !== undefined && value === operators.$ne) return false;
    if (
      operators.$gt !== undefined &&
      !(typeof value === 'number' && value > operators.$gt)
    ) {
      return false;
    }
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
});
