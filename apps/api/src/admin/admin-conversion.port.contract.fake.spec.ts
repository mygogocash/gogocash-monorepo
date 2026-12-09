import { Types } from 'mongoose';

import { MongoAdminConversionAdapter } from './admin-conversion.mongo.adapter';
import { describeAdminConversionPortContract } from './admin-conversion.port.contract';
import {
  mainConversionExportPipeline,
  mainConversionPagePipeline,
  mainCountPipeline,
} from './testing/admin-conversion-main-pipelines';
import {
  FakeAdminConversionStore,
  STORE_DOWN,
} from './testing/fake-admin-conversion-models';

/**
 * #6405 Parts 32b and 32c: the admin conversion port's contract in CI (the
 * list and export reads, and the single-record reads). The REAL MongoDB
 * adapter runs over in-memory stand-ins for its Conversion, User and Offer
 * models (the offers are also what the conversion join reads), so the
 * adapter's own calls are part of the CI gate;
 * `admin-conversion.port.contract.mongo.spec.ts` runs the same contract on a
 * real replica set.
 *
 * The cases after the contract pin each call the adapter sends against the
 * call `AdminService` sends today (`admin.service.ts` at `e91a2fe4fa` for
 * Part 32b and `0e7fedbee0` for Part 32c), including whether it is lean:
 * model, method, every argument (each pipeline whole, in key order), and
 * each chain step with its arguments. The joined reads are pinned once more
 * with every environment switch their stages read set, so an adapter that
 * builds a stage without reading one differs from main.
 */
const store = FakeAdminConversionStore.working();
const broken = FakeAdminConversionStore.broken();
const slow = FakeAdminConversionStore.timed(1_000);
slow.insert(
  'conversions',
  Array.from({ length: 6 }, (_, n) => ({ conversion_id: 640_532_100 + n })),
);

const adapterOn = (on: FakeAdminConversionStore) =>
  new MongoAdminConversionAdapter(
    on.conversionModel as never,
    on.userModel as never,
    on.offerModel as never,
  );

/** The `maxTimeMS` of each aggregate in a call log, in order. */
const maxTimeMSOf = (on: FakeAdminConversionStore) =>
  on.calls
    .filter((call) => call.method === 'aggregate')
    .map(
      (call) => (call.args[1] as { maxTimeMS?: number } | undefined)?.maxTimeMS,
    );

describeAdminConversionPortContract('fake models', () => ({
  port: () => adapterOn(store),
  reset: async () => store.reset(),
  store: async (kind, ...rows) => store.insert(kind, rows),
  aggregateOutsidePort: (pipeline) =>
    store.conversionModel.aggregate(pipeline as never).exec(),
  brokenPort: () => adapterOn(broken),
  expectStoreError: (error) => expect(error).toBe(STORE_DOWN),
  slowPort: () => adapterOn(slow),
  recordingPort: () => {
    store.calls.length = 0;
    return { port: adapterOn(store), maxTimeMSSent: () => maxTimeMSOf(store) };
  },
}));

describe('MongoAdminConversionAdapter: the calls main sends (#6405 Part 32b)', () => {
  const FILTER = { conversion_status: 'pending', market: { $in: ['TH'] } };
  const FEE = { system: 20, max_cap: 300 };
  const PAID_ONLY_FROM = new Date('2026-10-01T00:00:00.000Z');

  /** The same arguments, compared whole and in key order. */
  const expectArgs = (actual: unknown[], expected: unknown[]) => {
    expect(actual).toStrictEqual(expected);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  };

  /** The same calls, compared whole and in key order. */
  const expectCalls = (actual: unknown[], expected: unknown[]) => {
    expect(actual).toStrictEqual(expected);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  };

  const callsOf = async (act: () => Promise<unknown>) => {
    store.reset();
    await act();
    return store.calls.map(({ model, method, args, chain }) => ({
      model,
      method,
      args,
      chain,
    }));
  };

  const SWITCHES: Record<string, string> = {
    MAX_CAP_ENFORCE_FROM: '2026-08-01T00:00:00.000Z',
    UPSIZE_MAX_CAP_ENFORCE_FROM: '2026-09-01T00:00:00.000Z',
    CASHBACK_LOCK_ENABLED: '1',
  };

  /**
   * Runs `fn` with every environment switch the payout stages read set
   * (`set`) or removed (`unset`), then restores them as they were.
   */
  async function withSwitches<T>(
    mode: 'set' | 'unset',
    fn: () => Promise<T>,
  ): Promise<T> {
    const saved = Object.fromEntries(
      Object.keys(SWITCHES).map((key) => [key, process.env[key]]),
    );
    for (const [key, value] of Object.entries(SWITCHES)) {
      if (mode === 'set') process.env[key] = value;
      else delete process.env[key];
    }
    try {
      return await fn();
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }

  it('conversionPage sends aggregate(main page pipeline) then exec, as getConversionAll does', async () => {
    expectCalls(
      await callsOf(() =>
        adapterOn(store).conversionPage(
          FILTER,
          { skip: 40, limit: 20 },
          FEE,
          null,
        ),
      ),
      [
        {
          model: 'Conversion',
          method: 'aggregate',
          args: [mainConversionPagePipeline(FILTER, 40, 20, FEE, null)],
          chain: [['exec']],
        },
      ],
    );
  });

  it('conversionPage adds the paid-only facts to the projection when paidOnlyFrom is set, as getConversionAll does', async () => {
    const [call] = await callsOf(() =>
      adapterOn(store).conversionPage(
        FILTER,
        { skip: 0, limit: 20 },
        FEE,
        PAID_ONLY_FROM,
      ),
    );
    expectArgs(call.args, [
      mainConversionPagePipeline(FILTER, 0, 20, FEE, PAID_ONLY_FROM),
    ]);
    expect(JSON.stringify(call.args)).toContain('"admin_paid_only"');
  });

  it('conversionPage and conversionExportRows read every switch of the payout stages when the call is built, as main does', async () => {
    const [page, exported, mainPage, mainExport] = await withSwitches(
      'set',
      async () => [
        ...(await callsOf(() =>
          adapterOn(store).conversionPage(
            FILTER,
            { skip: 0, limit: 20 },
            FEE,
            null,
          ),
        )),
        ...(await callsOf(() =>
          adapterOn(store).conversionExportRows(FILTER, 10_001, FEE),
        )),
        mainConversionPagePipeline(FILTER, 0, 20, FEE, null),
        mainConversionExportPipeline(FILTER, 10_001, FEE),
      ],
    );
    const unset = await withSwitches('unset', async () =>
      JSON.stringify(mainConversionPagePipeline(FILTER, 0, 20, FEE, null)),
    );

    expectArgs((page as { args: unknown[] }).args, [mainPage]);
    expectArgs((exported as { args: unknown[] }).args, [mainExport]);
    // Each switch changes the stages, so a stage built without one differs.
    expect(JSON.stringify(mainPage)).not.toBe(unset);
    expect(JSON.stringify(mainPage)).toContain('2026-08-01T00:00:00.000Z');
    expect(JSON.stringify(mainPage)).toContain('2026-09-01T00:00:00.000Z');
    expect(JSON.stringify(mainPage)).toContain('$locked_cashback');
  });

  it('countConversions sends aggregate([$match, $count]) with no options then exec, as getConversionAll and exportConversionList do', async () => {
    expectCalls(
      await callsOf(() => adapterOn(store).countConversions(FILTER)),
      [
        {
          model: 'Conversion',
          method: 'aggregate',
          args: [mainCountPipeline(FILTER)],
          chain: [['exec']],
        },
      ],
    );
  });

  it('countConversionsInFrame sends aggregate([$match, $count], { maxTimeMS }) then exec, as conversionListSummary does', async () => {
    expectCalls(
      await callsOf(() =>
        adapterOn(store).countConversionsInFrame(FILTER, 5_000),
      ),
      [
        {
          model: 'Conversion',
          method: 'aggregate',
          args: [mainCountPipeline(FILTER), { maxTimeMS: 5_000 }],
          chain: [['exec']],
        },
      ],
    );
  });

  it('conversionExportRows sends aggregate(main export pipeline) then exec, as exportConversionList does', async () => {
    expectCalls(
      await callsOf(() =>
        adapterOn(store).conversionExportRows(FILTER, 10_001, FEE),
      ),
      [
        {
          model: 'Conversion',
          method: 'aggregate',
          args: [mainConversionExportPipeline(FILTER, 10_001, FEE)],
          chain: [['exec']],
        },
      ],
    );
  });

  it('findConversionsByIds sends find(filter).sort({ datetime_conversion: -1 }).lean(), awaited, as getConversionInWithdraw does', async () => {
    const filter = { conversion_id: { $in: [640_532_001] }, ...FILTER };
    expectCalls(
      await callsOf(() => adapterOn(store).findConversionsByIds(filter)),
      [
        {
          model: 'Conversion',
          method: 'find',
          args: [filter],
          chain: [['sort', { datetime_conversion: -1 }], ['lean'], ['then']],
        },
      ],
    );
  });

  it("createdConversionPage sends find(query).select('-raw').sort().skip().limit().lean(), awaited, as getCreatedConversions does", async () => {
    const query = { $or: [{ 'raw.source': 'admin_manual' }] };
    expectCalls(
      await callsOf(() =>
        adapterOn(store).createdConversionPage(query, { skip: 30, limit: 10 }),
      ),
      [
        {
          model: 'Conversion',
          method: 'find',
          args: [query],
          chain: [
            ['select', '-raw'],
            ['sort', { datetime_conversion: -1 }],
            ['skip', 30],
            ['limit', 10],
            ['lean'],
            ['then'],
          ],
        },
      ],
    );
  });

  it('countCreatedConversions sends countDocuments(query), awaited, as getCreatedConversions does', async () => {
    const query = { $or: [{ offer_name: 'reward_conversion_quest' }] };
    expectCalls(
      await callsOf(() => adapterOn(store).countCreatedConversions(query)),
      [
        {
          model: 'Conversion',
          method: 'countDocuments',
          args: [query],
          chain: [['then']],
        },
      ],
    );
  });

  it("storedInvolveMarket sends findOne({ conversion_id, source: { $in: ['involve', null] } }, { market: 1, _id: 0 }).lean().exec(), as main does", async () => {
    const calls = await callsOf(() =>
      adapterOn(store).storedInvolveMarket(640_532_001),
    );
    expectCalls(calls, [
      {
        model: 'Conversion',
        method: 'findOne',
        args: [
          { conversion_id: 640_532_001, source: { $in: ['involve', null] } },
          { market: 1, _id: 0 },
        ],
        chain: [['lean'], ['exec']],
      },
    ]);
    expect(Object.keys(calls[0].args[0] as object)).toEqual([
      'conversion_id',
      'source',
    ]);
  });
});

describe('MongoAdminConversionAdapter: the single-record calls main sends (#6405 Part 32c)', () => {
  /** The same calls, compared whole and in key order. */
  const expectCalls = (actual: unknown[], expected: unknown[]) => {
    expect(actual).toStrictEqual(expected);
    expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
  };

  const callsOf = async (act: () => Promise<unknown>) => {
    store.reset();
    await act();
    return store.calls.map(({ model, method, args, chain }) => ({
      model,
      method,
      args,
      chain,
    }));
  };

  const MEMBER = new Types.ObjectId('6405ad000000000000000001');

  it('findConversionByConversionId sends findOne({ conversion_id }).lean().exec(), as releaseQuarantinedConversion does', async () => {
    expectCalls(
      await callsOf(() =>
        adapterOn(store).findConversionByConversionId('640532001'),
      ),
      [
        {
          model: 'Conversion',
          method: 'findOne',
          args: [{ conversion_id: '640532001' }],
          chain: [['lean'], ['exec']],
        },
      ],
    );
  });

  it('findInvolveConversionMember sends findById(id), awaited and hydrated (no lean), as getConversionInvolveAll does', async () => {
    expectCalls(
      await callsOf(() => adapterOn(store).findInvolveConversionMember(MEMBER)),
      [
        {
          model: 'User',
          method: 'findById',
          args: [MEMBER],
          chain: [['then']],
        },
      ],
    );
  });

  it('findMemberForManualConversion sends findById(id text).lean(), awaited, as addManualConversion does', async () => {
    expectCalls(
      await callsOf(() =>
        adapterOn(store).findMemberForManualConversion(MEMBER.toHexString()),
      ),
      [
        {
          model: 'User',
          method: 'findById',
          args: [MEMBER.toHexString()],
          chain: [['lean'], ['then']],
        },
      ],
    );
  });

  it("findInvolveOffer sends findOne({ source: 'involve', offer_id }).select('offer_name merchant_id currency').lean(), awaited, as addManualConversion does", async () => {
    expectCalls(await callsOf(() => adapterOn(store).findInvolveOffer(7_101)), [
      {
        model: 'Offer',
        method: 'findOne',
        args: [{ source: 'involve', offer_id: 7_101 }],
        chain: [
          ['select', 'offer_name merchant_id currency'],
          ['lean'],
          ['then'],
        ],
      },
    ]);
  });

  it("findLegacyOffer sends findOne({ source: { $exists: false }, offer_id }).select('offer_name merchant_id currency').lean(), awaited, as addManualConversion does", async () => {
    expectCalls(await callsOf(() => adapterOn(store).findLegacyOffer(7_101)), [
      {
        model: 'Offer',
        method: 'findOne',
        args: [{ source: { $exists: false }, offer_id: 7_101 }],
        chain: [
          ['select', 'offer_name merchant_id currency'],
          ['lean'],
          ['then'],
        ],
      },
    ]);
  });

  it("findConversionByMerchantOrder sends findOne({ merchant_id, adv_sub2 }).select('_id conversion_id conversion_status').lean(), awaited, as addManualConversion does", async () => {
    expectCalls(
      await callsOf(() =>
        adapterOn(store).findConversionByMerchantOrder(51_001, 'ORDER-A7'),
      ),
      [
        {
          model: 'Conversion',
          method: 'findOne',
          args: [{ merchant_id: 51_001, adv_sub2: 'ORDER-A7' }],
          chain: [
            ['select', '_id conversion_id conversion_status'],
            ['lean'],
            ['then'],
          ],
        },
      ],
    );
  });
});

describe('FakeAdminConversionStore seeds only what the unique indexes allow (#6405 Part 32b)', () => {
  const identity = (account: string, providerId: string) => ({
    source: 'involve',
    provider_account: account,
    provider_conversion_id: providerId,
  });
  const duplicateKeyOf = (seed: () => void): unknown => {
    try {
      seed();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  it('keeps each field of the provider identity apart: two pairs that read alike when joined both insert', async () => {
    const store = FakeAdminConversionStore.working();
    store.insert('conversions', [
      identity('a|string:b', 'c'),
      identity('a', 'b|string:c'),
    ]);
    await expect(adapterOn(store).countCreatedConversions({})).resolves.toBe(2);
  });

  it("refuses a second member with the same id_firebase, or a second with none, with MongoDB's duplicate key error, keeping the rows before it", async () => {
    const store = FakeAdminConversionStore.working();
    const member = (hex: string, firebase?: string) => ({
      _id: new Types.ObjectId(hex),
      ...(firebase === undefined ? {} : { id_firebase: firebase }),
    });
    const repeated = duplicateKeyOf(() =>
      store.insert('users', [
        member('6405ad000000000000000001', 'synthetic-firebase-1'),
        member('6405ad000000000000000002', 'synthetic-firebase-1'),
      ]),
    );
    const missing = duplicateKeyOf(() =>
      store.insert('users', [
        member('6405ad000000000000000003'),
        member('6405ad000000000000000004'),
      ]),
    );
    expect(repeated).toMatchObject({ name: 'MongoServerError', code: 11000 });
    expect(missing).toMatchObject({ name: 'MongoServerError', code: 11000 });
    const port = adapterOn(store);
    await expect(
      port.findMemberForManualConversion('6405ad000000000000000001'),
    ).resolves.toMatchObject({ id_firebase: 'synthetic-firebase-1' });
    await expect(
      port.findMemberForManualConversion('6405ad000000000000000002'),
    ).resolves.toBeNull();
    await expect(
      port.findMemberForManualConversion('6405ad000000000000000003'),
    ).resolves.toEqual({ _id: new Types.ObjectId('6405ad000000000000000003') });
    await expect(
      port.findMemberForManualConversion('6405ad000000000000000004'),
    ).resolves.toBeNull();
  });

  it("refuses the same provider identity twice with MongoDB's duplicate key error, keeping the rows before it", async () => {
    const store = FakeAdminConversionStore.working();
    const error = duplicateKeyOf(() =>
      store.insert('conversions', [identity('a', 'b'), identity('a', 'b')]),
    );
    expect(error).toMatchObject({ name: 'MongoServerError', code: 11000 });
    await expect(adapterOn(store).countCreatedConversions({})).resolves.toBe(1);
  });
});
