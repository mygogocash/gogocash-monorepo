import { Types } from 'mongoose';
import { mapAccesstradeConversionToConversionPayload } from 'src/accesstrade/accesstrade.mappers';
import { mapOptimiseConversionToConversionPayload } from 'src/optimise/optimise.mappers';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { MongoConversionLifecycleAdapter } from 'src/quest-task-engine/conversion-lifecycle.mongo.adapter';
import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

/**
 * #3110: Optimise and AccessTrade orders against the REAL conversion lifecycle
 * on its pre-task-v2 (legacy) path, which production runs. The conversions
 * store below enforces the production unique index on `conversion_id`
 * (`conversion_id_1`, docs/mongo-index-baseline.md): an insert that reuses a
 * stored id throws E11000, as Mongo does.
 */
const USER_ID = 'aaaaaaaaaaaaaaaaaaaa3516';
const RELEASE_AT = new Date('2026-10-22T03:00:00.000Z');

type Doc = Record<string, unknown>;

function same(left: unknown, right: unknown): boolean {
  return String(left) === String(right);
}

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    if (key === '$and') {
      return (condition as Doc[]).every((part) => matches(doc, part));
    }
    if (key === '$or') {
      return (condition as Doc[]).some((part) => matches(doc, part));
    }
    const value = doc[key];
    if (
      condition &&
      typeof condition === 'object' &&
      !(condition instanceof Types.ObjectId) &&
      !(condition instanceof Date)
    ) {
      return Object.entries(condition as Doc).every(([operator, operand]) => {
        if (operator === '$exists') return (value !== undefined) === operand;
        if (operator === '$in') {
          return (operand as unknown[]).some((option) =>
            option === null
              ? value === undefined || value === null
              : same(value, option),
          );
        }
        throw new Error(`unsupported operator ${operator}`);
      });
    }
    return value !== undefined && same(value, condition);
  });
}

function copy(doc: Doc): Doc {
  const raw = doc.raw;
  return raw && typeof raw === 'object'
    ? { ...doc, raw: { ...(raw as Doc) } }
    : { ...doc };
}

function project(doc: Doc, fields: string[]): Doc {
  const out: Doc = { _id: doc._id };
  for (const field of fields) {
    if (field.startsWith('raw.')) {
      const raw = doc.raw as Doc | undefined;
      if (raw && typeof raw === 'object') {
        const projected = (out.raw ?? {}) as Doc;
        out.raw = projected;
        const key = field.slice('raw.'.length);
        if (key in raw) projected[key] = raw[key];
      }
    } else if (field in doc) {
      out[field] = doc[field];
    }
  }
  return out;
}

function projectingQuery(found: Doc | null) {
  return {
    ...queryReturning(found),
    select: (projection: string) =>
      queryReturning(
        found === null
          ? null
          : project(found, projection.split(/\s+/).filter(Boolean)),
      ),
  };
}

function duplicateKey(): Error {
  return Object.assign(
    new Error(
      'E11000 duplicate key error collection: gogocash.conversions index: conversion_id_1',
    ),
    { code: 11000 },
  );
}

function memoryConversions(initial: Doc[]) {
  const docs = initial.map((doc) => copy(doc));
  const reads: Doc[] = [];
  const find = (filter: Doc) => docs.find((doc) => matches(doc, filter));
  return {
    docs,
    reads,
    model: {
      findOne: jest.fn((filter: Doc) => {
        reads.push(filter);
        const found = find(filter);
        return projectingQuery(found ? copy(found) : null);
      }),
      findOneAndUpdate: jest.fn(
        async (
          filter: Doc,
          update: { $set?: Doc; $setOnInsert?: Doc },
          options?: Doc,
        ) => {
          const found = find(filter);
          if (found) {
            const next = { ...found, ...(update.$set ?? {}) };
            if (
              docs.some(
                (doc) =>
                  doc !== found && same(doc.conversion_id, next.conversion_id),
              )
            ) {
              throw duplicateKey();
            }
            Object.assign(found, update.$set ?? {});
            return copy(found);
          }
          if (!options?.upsert) return null;
          const inserted: Doc = {
            _id: new Types.ObjectId(),
            ...(update.$setOnInsert ?? {}),
            ...(update.$set ?? {}),
          };
          if (
            docs.some((doc) => same(doc.conversion_id, inserted.conversion_id))
          ) {
            throw duplicateKey();
          }
          docs.push(inserted);
          return copy(inserted);
        },
      ),
      updateOne: jest.fn(),
    },
  };
}

function build(initial: Doc[] = []) {
  const store = memoryConversions(initial);
  const quarantineModel = { updateOne: jest.fn().mockResolvedValue({}) };
  const lifecycle = new QuestConversionLifecycleService(
    { collection: jest.fn() } as never,
    new MongoConversionLifecycleAdapter(
      store.model as never,
      { create: jest.fn() } as never,
      quarantineModel as never,
      { create: jest.fn() } as never,
      { collection: jest.fn() } as never,
    ),
    {
      durableJournalRequired: jest.fn().mockResolvedValue(false),
      assertReady: jest.fn(),
    } as never,
    { freezeMatchingInSession: jest.fn() } as never,
  );
  const offerModel = {
    findOne: jest.fn((filter: Doc) =>
      queryReturning(filter.source === 'manual' ? null : { merchant_id: 50 }),
    ),
  };
  // The member holds a mint for every offer, so each order is attributed.
  const deeplinks = {
    exists: jest.fn().mockResolvedValue({ _id: 'mint' }),
    findOne: jest.fn(() =>
      queryReturning({
        _id: 'mint',
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ),
  };
  const memberModel = {
    findById: jest.fn(() =>
      queryReturning({ _id: new Types.ObjectId(USER_ID), market: 'TH' }),
    ),
  };
  const service = new ConversionIngestService(
    store.model as never,
    offerModel as never,
    new MongoConversionIngestAdapter(
      offerModel as never,
      deeplinks as never,
      store.model as never,
      undefined as never,
      undefined as never,
      memberModel as never,
    ),
    memberModel as never,
    lifecycle,
  );
  const rowFor = (providerConversionId: string) =>
    store.docs.filter(
      (doc) => doc.provider_conversion_id === providerConversionId,
    );
  return { service, store, quarantineModel, rowFor };
}

function optimiseOrder(conversionId: string, status = 'pending') {
  return mapOptimiseConversionToConversionPayload({
    conversionId,
    productId: 1001,
    advertiserId: 50,
    campaignName: 'Shop',
    status,
    conversionDate: '2026-10-01T10:00:00Z',
    currency: 'THB',
    orderValue: 500,
    commission: 25,
    uniqueIds: { uid: USER_ID },
  }) as Doc;
}

function accesstradeOrder(conversionId: string, status = 'pending') {
  return mapAccesstradeConversionToConversionPayload({
    conversionId,
    campaignId: 1001,
    campaignName: 'Shop',
    status,
    conversionTime: '2026-10-01T10:00:00Z',
    currency: 'THB',
    totalAmount: 500,
    reward: 25,
    subIds: [{ label: 'uid', value: USER_ID }],
  }) as Doc;
}

/** A row a mapper stored before #3110 (or since), under `conversionId`. */
function storedRow(
  source: 'optimise' | 'accesstrade',
  providerConversionId: string,
  conversionId: number,
  over: Doc = {},
): Doc {
  return {
    _id: new Types.ObjectId(),
    conversion_id: conversionId,
    provider_conversion_id: providerConversionId,
    provider_account: 'default',
    source,
    conversion_status: 'pending',
    offer_id: 1001,
    // The Optimise mapper takes the advertiser, AccessTrade the campaign.
    merchant_id: source === 'optimise' ? 50 : 1001,
    offer_name: 'Shop',
    aff_sub1: `user_id:${USER_ID}`,
    user_id: new Types.ObjectId(USER_ID),
    currency: 'THB',
    sale_amount: 500,
    payout: 25,
    datetime_conversion: new Date('2026-10-01T10:00:00Z'),
    raw: { source: `${source}_pull` },
    ...over,
  };
}

// Pinned: what main's mappers stored (31-bit) and what #3110 stores (52-bit).
const LEGACY_OPT12345 = 345128345;
const LEGACY_AT_ORD_998 = 595551142;
const LEGACY_AA_AND_BB = 1010183577;
const NEW_OPT12345 = 8987341635016171;
const NEW_AT_ORD_998 = 5885654778311708;
const ABOVE_EVERY_OTHER_ID = 2 ** 52; // 4503599627370496

describe('#3110: Optimise and AccessTrade conversion ids no longer collide', () => {
  it('N1: given two Optimise orders whose old 31-bit ids collide > then both are stored and nothing is held', async () => {
    const { service, store, quarantineModel, rowFor } = build();

    await service.upsertFromAuthoritativePull(optimiseOrder('Aa'), 'optimise');
    await service.upsertFromAuthoritativePull(optimiseOrder('BB'), 'optimise');

    expect(rowFor('Aa')).toHaveLength(1);
    expect(rowFor('BB')).toHaveLength(1);
    expect(store.docs).toHaveLength(2);
    expect(quarantineModel.updateOne).not.toHaveBeenCalled();
  });

  it('N2: given an Involve order stored under the id the old hash gives an Optimise order > then the Optimise order is stored too and the Involve row is untouched', async () => {
    const involveRow: Doc = {
      _id: new Types.ObjectId(),
      conversion_id: LEGACY_OPT12345,
      source: 'involve',
      provider_account: 'default',
      conversion_status: 'approved',
      offer_id: 4648,
      merchant_id: 1,
      offer_name: 'Lazada',
      payout: 30,
    };
    const { service, store, quarantineModel, rowFor } = build([involveRow]);

    await service.upsertFromAuthoritativePull(
      optimiseOrder('OPT12345'),
      'optimise',
    );

    expect(rowFor('OPT12345')).toHaveLength(1);
    expect(store.docs[0]).toMatchObject({
      conversion_id: LEGACY_OPT12345,
      source: 'involve',
      conversion_status: 'approved',
    });
    expect(quarantineModel.updateOne).not.toHaveBeenCalled();
  });

  it.each([
    ['optimise', () => optimiseOrder('OPT12345'), 'OPT12345', NEW_OPT12345],
    [
      'accesstrade',
      () => accesstradeOrder('AT-ORD-998'),
      'AT-ORD-998',
      NEW_AT_ORD_998,
    ],
  ] as const)(
    'N3: given a new %s order > then it is stored under its 52-bit id, above every Involve id',
    async (source, order, providerId, expected) => {
      const { service, rowFor } = build();

      await service.upsertFromAuthoritativePull(order(), source);

      const [row] = rowFor(providerId);
      expect(row.conversion_id).toBe(expected);
      expect(row.conversion_id as number).toBeGreaterThan(ABOVE_EVERY_OTHER_ID);
    },
  );

  it.each([
    [
      'optimise',
      () => optimiseOrder('OPT12345', 'validated'),
      'OPT12345',
      LEGACY_OPT12345,
    ],
    [
      'accesstrade',
      () => accesstradeOrder('AT-ORD-998', 'success'),
      'AT-ORD-998',
      LEGACY_AT_ORD_998,
    ],
  ] as const)(
    'N4: given an %s order stored before #3110 under its 31-bit id > then a re-read updates that row and keeps its id',
    async (source, order, providerId, legacyId) => {
      const { service, store, rowFor } = build([
        storedRow(source, providerId, legacyId),
      ]);

      await service.upsertFromAuthoritativePull(order(), source);

      expect(store.docs).toHaveLength(1);
      expect(rowFor(providerId)[0]).toMatchObject({
        conversion_id: legacyId,
        conversion_status: 'approved',
      });
    },
  );

  it('N5: given a released pending order stored before #3110 > then a network approval still finds it and changes nothing', async () => {
    const { service, rowFor } = build([
      storedRow('optimise', 'OPT12345', LEGACY_OPT12345, {
        flagged: false,
        hold_release: {
          at: RELEASE_AT,
          by: 'ops@gogocash.co',
          reason: 'unmatched_attribution',
        },
      }),
    ]);

    await expect(
      service.upsertFromNetworkPostback(
        optimiseOrder('OPT12345', 'approved'),
        'optimise',
      ),
    ).resolves.toBeNull();

    expect(rowFor('OPT12345')[0]).toMatchObject({
      conversion_id: LEGACY_OPT12345,
      conversion_status: 'pending',
    });
  });

  it('N6: given an order already stored under its 52-bit id > then a re-read keeps that id', async () => {
    const { service, store, rowFor } = build([
      storedRow('optimise', 'OPT12345', NEW_OPT12345),
    ]);

    await service.upsertFromAuthoritativePull(
      optimiseOrder('OPT12345', 'validated'),
      'optimise',
    );

    expect(store.docs).toHaveLength(1);
    expect(rowFor('OPT12345')[0]).toMatchObject({
      conversion_id: NEW_OPT12345,
      conversion_status: 'approved',
    });
  });

  it('N7: given an Involve pull > then its conversion_id is used as sent and no id lookup is made', async () => {
    const { service, store } = build();

    await service.upsertFromAuthoritativePull(
      {
        conversion_id: 900003524,
        provider_conversion_id: '900003524',
        conversion_status: 'pending',
        offer_id: 1001,
        merchant_id: 50,
        offer_name: 'Shop',
        datetime_conversion: new Date('2026-10-01T10:00:00Z'),
        currency: 'THB',
        sale_amount: 500,
        payout: 25,
        aff_sub1: `user_id:${USER_ID}`,
      },
      'involve',
    );

    expect(store.docs).toHaveLength(1);
    expect(store.docs[0].conversion_id).toBe(900003524);
    expect(
      store.reads.some(
        (filter) =>
          typeof filter.conversion_id === 'object' &&
          filter.conversion_id !== null &&
          '$in' in (filter.conversion_id as Doc),
      ),
    ).toBe(false);
  });

  it('N8: given a network write > then the first conversions read is the indexed id lookup', async () => {
    const { service, store } = build();

    await service.upsertFromAuthoritativePull(
      optimiseOrder('OPT12345'),
      'optimise',
    );

    expect(store.reads[0]).toEqual({
      conversion_id: { $in: [NEW_OPT12345, LEGACY_OPT12345] },
      source: 'optimise',
      provider_conversion_id: 'OPT12345',
    });
  });

  it("N9: given a stored pre-#3110 row of another order with the same 31-bit id > then a new order does not take that row's id", async () => {
    const { service, store, quarantineModel, rowFor } = build([
      storedRow('optimise', 'Aa', LEGACY_AA_AND_BB),
    ]);

    await service.upsertFromAuthoritativePull(optimiseOrder('BB'), 'optimise');

    expect(rowFor('Aa')[0].conversion_id).toBe(LEGACY_AA_AND_BB);
    expect(rowFor('BB')).toHaveLength(1);
    expect(rowFor('BB')[0].conversion_id).not.toBe(LEGACY_AA_AND_BB);
    expect(store.docs).toHaveLength(2);
    expect(quarantineModel.updateOne).not.toHaveBeenCalled();
  });

  it('N10: given an order stored under its 52-bit id and a payload still carrying the old 31-bit id (a reverted mapper) > then the stored row keeps its 52-bit id', async () => {
    const { service, store, rowFor } = build([
      storedRow('optimise', 'OPT12345', NEW_OPT12345),
    ]);
    const revertedPayload = {
      ...optimiseOrder('OPT12345', 'validated'),
      conversion_id: LEGACY_OPT12345,
    };

    await service.upsertFromAuthoritativePull(revertedPayload, 'optimise');

    expect(store.docs).toHaveLength(1);
    expect(rowFor('OPT12345')[0]).toMatchObject({
      conversion_id: NEW_OPT12345,
      conversion_status: 'approved',
    });
  });
});
