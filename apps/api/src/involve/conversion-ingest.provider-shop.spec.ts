import { Logger } from '@nestjs/common';

import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

/*
 * #2835: ingest keeps Shopee's shop from adv_sub5 on an Involve Shopee TH
 * order, once, and a feed can never set or change it.
 */

type Doc = Record<string, unknown>;

const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3516';
const CONVERSION_ID = 900002;
const SAME = '123456789 | PREFERRED_CB | ORDERED_IN_SAME_SHOP';
const POSTBACK = { adapter: 'postback', authoritative: false } as const;
const STAMP_FILTER = {
  conversion_id: CONVERSION_ID,
  source: { $in: ['involve', null] },
  provider_shop_id: null,
};
// The stamp never moves updatedAt: the #3110 re-read windows read it.
const STAMP_OPTIONS = { timestamps: false };

// MongoDB's semantics for the operators these writes use: `$in` holding null,
// and a bare null, match a missing or null field. `$ne` matches a missing field
// unless it names null.
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const value = doc[key];
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Date)
    ) {
      return Object.entries(condition as Doc).every(([operator, operand]) => {
        if (operator === '$ne') {
          return operand === null
            ? value !== undefined && value !== null
            : value !== operand;
        }
        if (operator !== '$in') {
          throw new Error(`unsupported operator ${operator}`);
        }
        return (operand as unknown[]).some((option) =>
          option === null
            ? value === undefined || value === null
            : value === option,
        );
      });
    }
    return condition === null
      ? value === undefined || value === null
      : value === condition;
  });
}

describe('conversion ingest > Shopee shop from adv_sub5 (#2835)', () => {
  const conversionModel = {
    findOne: jest.fn(() => queryReturning(null)),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn(),
  };
  const offerModel = {
    findOne: jest.fn(() => queryReturning({ merchant_id: 103877 })),
  };
  const deeplinkModel = {
    exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }),
    findOne: jest.fn(() => queryReturning({ _id: 'dl-stub' })),
  };
  const userModel = {
    findById: jest.fn(() => ({
      lean: () => ({ exec: () => Promise.resolve(null) }),
    })),
  };
  const lifecycle = { ingest: jest.fn() };
  let store: Doc;

  // `null` (not undefined, which would take the default) selects the legacy
  // direct-write branch of storeConversion.
  function makeService(
    lifecycleService: unknown = lifecycle,
  ): ConversionIngestService {
    return new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      new MongoConversionIngestAdapter(
        offerModel as never,
        deeplinkModel as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        userModel as never,
      ),
      userModel as never,
      lifecycleService as unknown as QuestConversionLifecycleService,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
  }

  const shopeeRow = (overrides: Doc = {}): Doc => ({
    conversion_id: CONVERSION_ID,
    offer_id: 5031,
    merchant_id: 103877,
    source: 'involve',
    offer_name: 'Shopee TH - CPS',
    aff_sub1: `user_id:${USER_ID}`,
    conversion_status: 'pending',
    currency: 'THB',
    sale_amount: 1200,
    payout: 17,
    base_payout: 17,
    bonus_payout: 0,
    datetime_conversion: new Date('2026-10-20T00:00:00.000Z'),
    adv_sub5: SAME,
    ...overrides,
  });

  const ingested = (): Doc => {
    const calls = lifecycle.ingest.mock.calls;
    return calls[calls.length - 1][0] as Doc;
  };

  const shopWrites = (): Doc[] =>
    conversionModel.updateOne.mock.calls
      .map(([filter]) => filter as Doc)
      .filter((filter) => 'provider_shop_id' in filter);

  // The invocation order of each `updateOne` write that `pick` accepts.
  const writeOrders = (pick: (filter: Doc, set: Doc) => boolean): number[] =>
    conversionModel.updateOne.mock.calls.flatMap(([filter, update], index) =>
      pick(filter as Doc, (update as { $set?: Doc } | undefined)?.$set ?? {})
        ? [conversionModel.updateOne.mock.invocationCallOrder[index]]
        : [],
    );

  beforeEach(() => {
    jest.clearAllMocks();
    store = { conversion_id: CONVERSION_ID, source: 'involve' };
    lifecycle.ingest.mockReset().mockImplementation(async (payload: Doc) => {
      Object.assign(store, payload);
      return { outcome: 'applied', transition_version: 1 };
    });
    conversionModel.findOne
      .mockReset()
      .mockImplementation(() => queryReturning(null));
    conversionModel.findOneAndUpdate
      .mockReset()
      .mockImplementation(async (_filter: Doc, doc: Doc) => {
        Object.assign(store, doc);
        return store;
      });
    conversionModel.updateOne
      .mockReset()
      .mockImplementation(async (filter: Doc, update: { $set: Doc }) => {
        const found = matches(store, filter);
        if (found) Object.assign(store, update.$set);
        return { matchedCount: found ? 1 : 0, modifiedCount: found ? 1 : 0 };
      });
  });

  it('given an Involve Shopee TH order whose adv_sub5 names its shop > then the stored order keeps the shop id, the shop type and the same-shop flag', async () => {
    await makeService().upsertConversion(shopeeRow(), POSTBACK);

    expect(conversionModel.updateOne).toHaveBeenCalledWith(
      STAMP_FILTER,
      {
        $set: {
          provider_shop_id: '123456789',
          provider_shop_type: 'PREFERRED_CB',
          provider_same_shop: true,
        },
      },
      STAMP_OPTIONS,
    );
    expect(store).toMatchObject({
      provider_shop_id: '123456789',
      provider_shop_type: 'PREFERRED_CB',
      provider_same_shop: true,
    });
  });

  it('keeps the first shop through a later notice that names another', async () => {
    const service = makeService();
    await service.upsertConversion(shopeeRow(), POSTBACK);
    await service.upsertConversion(
      shopeeRow({
        adv_sub5: '987654321 | C2C_NON_CB | ORDERED_IN_DIFFERENT_SHOP',
      }),
      POSTBACK,
    );

    expect(shopWrites()).toHaveLength(2);
    expect(store).toMatchObject({
      provider_shop_id: '123456789',
      provider_shop_type: 'PREFERRED_CB',
      provider_same_shop: true,
    });
  });

  it('keeps the shop when a later notice has an empty adv_sub5', async () => {
    const service = makeService();
    await service.upsertConversion(shopeeRow(), POSTBACK);
    await service.upsertConversion(shopeeRow({ adv_sub5: '' }), POSTBACK);

    expect(shopWrites()).toHaveLength(1);
    expect(store).toMatchObject({
      provider_shop_id: '123456789',
      provider_shop_type: 'PREFERRED_CB',
      provider_same_shop: true,
    });
  });

  it('given a feed that sends the shop fields itself > then ingest strips them and keeps only what adv_sub5 says', async () => {
    await makeService().upsertConversion(
      shopeeRow({
        provider_shop_id: '999',
        provider_shop_type: 'FORGED',
        provider_same_shop: true,
        adv_sub5: '123456789 | PREFERRED_CB | ORDERED_IN_DIFFERENT_SHOP',
      }),
      POSTBACK,
    );

    expect(ingested()).not.toHaveProperty('provider_shop_id');
    expect(ingested()).not.toHaveProperty('provider_shop_type');
    expect(ingested()).not.toHaveProperty('provider_same_shop');
    expect(store).toMatchObject({
      provider_shop_id: '123456789',
      provider_shop_type: 'PREFERRED_CB',
      provider_same_shop: false,
    });
  });

  it('given another Involve programme with the same adv_sub5 shape > then nothing is stamped', async () => {
    await makeService().upsertConversion(
      shopeeRow({ offer_id: 10, merchant_id: 77, offer_name: 'Shop TH - CPS' }),
      POSTBACK,
    );

    expect(shopWrites()).toHaveLength(0);
    expect(store).not.toHaveProperty('provider_shop_id');
  });

  it('given merchant 103877 under another offer id > then the shop is stamped', async () => {
    await makeService().upsertConversion(
      shopeeRow({ offer_id: 9999 }),
      POSTBACK,
    );

    expect(store).toMatchObject({ provider_shop_id: '123456789' });
  });

  it('given the stamp write fails > then the ingest still returns the stored order and logs provider_shop_stamp_failed', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    conversionModel.updateOne.mockRejectedValue(new Error('write failed'));

    await expect(
      makeService().upsertConversion(shopeeRow(), POSTBACK),
    ).resolves.toEqual(
      expect.objectContaining({ conversion_id: CONVERSION_ID }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        `provider_shop_stamp_failed conversion_id=${CONVERSION_ID}`,
      ),
    );
    warn.mockRestore();
  });

  it.each(['duplicate', 'stale'])(
    'given a stored order with no shop and a notice the lifecycle answers %s (a re-read or a retry) > then the shop is still stamped',
    async (outcome) => {
      lifecycle.ingest
        .mockReset()
        .mockImplementation(async () => ({ outcome, transition_version: 1 }));

      await makeService().upsertConversion(shopeeRow(), POSTBACK);

      expect(conversionModel.updateOne).toHaveBeenCalledWith(
        STAMP_FILTER,
        {
          $set: {
            provider_shop_id: '123456789',
            provider_shop_type: 'PREFERRED_CB',
            provider_same_shop: true,
          },
        },
        STAMP_OPTIONS,
      );
      expect(store).toMatchObject({
        provider_shop_id: '123456789',
        provider_shop_type: 'PREFERRED_CB',
        provider_same_shop: true,
      });
    },
  );

  it('given the legacy direct write (no lifecycle) > then the shop is stamped too', async () => {
    await makeService(null).upsertConversion(shopeeRow(), POSTBACK);

    expect(conversionModel.findOneAndUpdate).toHaveBeenCalled();
    expect(store).toMatchObject({
      provider_shop_id: '123456789',
      provider_shop_type: 'PREFERRED_CB',
      provider_same_shop: true,
    });
  });

  // The row is created by the write itself, so a stamp that runs before the
  // write matches nothing. The seeded row in beforeEach hides that, so these
  // tests start with no row stored.
  it('given the first Involve Shopee TH order, with no row stored yet, through the lifecycle > then the new row keeps the shop id, the shop type and the same-shop flag', async () => {
    store = {};

    await makeService().upsertConversion(shopeeRow(), POSTBACK);

    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(store).toMatchObject({
      conversion_id: CONVERSION_ID,
      provider_shop_id: '123456789',
      provider_shop_type: 'PREFERRED_CB',
      provider_same_shop: true,
    });
  });

  it('given the first Involve Shopee TH order, with no row stored yet, through the legacy direct write > then the new row keeps the shop id, the shop type and the same-shop flag', async () => {
    store = {};

    await makeService(null).upsertConversion(shopeeRow(), POSTBACK);

    expect(conversionModel.findOneAndUpdate).toHaveBeenCalled();
    expect(store).toMatchObject({
      conversion_id: CONVERSION_ID,
      provider_shop_id: '123456789',
      provider_shop_type: 'PREFERRED_CB',
      provider_same_shop: true,
    });
  });

  // The partner word goes last (#3484 M1), so the shop stamp must come before it.
  it.each<[string, unknown]>([
    ['lifecycle', lifecycle],
    ['legacy', null],
  ])(
    'given the first Involve Shopee TH order through the %s branch, with the partner word pending > then the shop stamp is written before the partner word, and both are stored',
    async (_branch, lifecycleService) => {
      store = {};

      await makeService(lifecycleService).upsertConversion(
        shopeeRow(),
        POSTBACK,
        { network: 'involve', word: 'pending' },
      );

      const stamps = writeOrders((filter) => 'provider_shop_id' in filter);
      const words = writeOrders((_filter, set) => 'partner_status' in set);
      expect({ stamps: stamps.length, words: words.length }).toEqual({
        stamps: 1,
        words: 1,
      });
      expect(stamps[0]).toBeLessThan(words[0]);
      expect(store).toMatchObject({
        provider_shop_id: '123456789',
        partner_status: 'pending',
      });
    },
  );
});
