import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import type { EffectSource } from 'src/test-support/recorded-response';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  mongoCommandLog,
  recordedServiceCalls,
} from 'src/test-support/recorded-service-call';

import {
  assertInvolveCardAllowsCashback,
  assertInvolveProgrammeAllowsCashback,
  assertInvolveWrappedProgrammeAllowsCashback,
  involveProgrammeForbidsCashback,
  programmeForbidsCashbackFor,
} from './cashback-allowed';
import {
  loadLinkedBrandNames,
  type LinkedBrandNames,
} from './customer-offer-names';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #6463 Part 5. The cashback-allowed and customer offer-name reads, recorded
 * on the unchanged helpers before they moved behind the ports. Clock is not
 * fixed: neither answer depends on time.
 *
 * Each step records two views of the driver commands. `commands` is the
 * harness summary (filter, limit, sort, projection). It has no `distinct`
 * and it compares objects without regard to key order. `exact` is every
 * command whole, as the string the driver was handed, so `distinct`, the
 * order the keys were sent in and any option (`maxTimeMS`, a hint) are pinned
 * too. Only `lsid`, `txnNumber`, `$clusterTime` and `$db` are dropped.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const BRAND_SHOWN = '64b0a0000000000000000001';
const BRAND_SECOND = '64b0a0000000000000000002';
const BRAND_DISABLED = '64b0a0000000000000000003';
const BRAND_BLANK = '64b0a0000000000000000004';
const BRAND_NULL_DISABLED = '64b0a0000000000000000005';
const BRAND_UNLINKED = '64b0a0000000000000000006';
const BRAND_NO_NAME = '64b0a0000000000000000007';
const BRAND_UNKNOWN = '64b0a0000000000000000099';

describeLocalMongo(
  'offer cashback-allowed and brand-name reads, recorded before the port (#6463 Part 5)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let offers: Model<Offer>;
    let brands: Model<Brand>;
    const replay = recordedServiceCalls(
      `${__dirname}/../test-support/recorded/offer-cashback-allowed`,
      {
        effects: {
          commands: mongoCommandLog(() => connection, ['offers', 'brands']),
          exact: exactCommandLog(() => connection, ['offers', 'brands']),
        },
      },
    );

    beforeAll(async () => {
      const database = `recorded_offer_cashback_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      offers = connection.model(Offer.name, OfferSchema);
      brands = connection.model(Brand.name, BrandSchema);
      await offers.createCollection();
      await brands.createCollection();
      // The server's own unique `{ source, offer_id }` index refuses a seed
      // the real collection could not hold.
      await offers.createIndexes();
      await brands.createIndexes();
      const names = [offers, brands]
        .map((ready) => `${ready.modelName}:${ready.collection.name}`)
        .sort();
      for (const required of ['Brand:brands', 'Offer:offers']) {
        if (!names.includes(required)) {
          throw new Error(`Expected ${required}. Models: ${names.join(', ')}`);
        }
      }
      // A legacy row has no `source` field at all, or a null one. The unique
      // index allows one row per (source, offer_id), so a card has at most
      // one Involve row and one legacy row.
      await offers.collection.insertMany([
        { offer_id: 1001, source: 'involve', cashback_allowed: false },
        { offer_id: 1001, cashback_allowed: false },
        { offer_id: 1002, source: 'involve', cashback_allowed: true },
        { offer_id: 1003, source: 'involve' },
        { offer_id: 1004, source: 'involve', cashback_allowed: null },
        { offer_id: 1005, source: 'manual', cashback_allowed: false },
        { offer_id: 1005, source: 'optimise', cashback_allowed: false },
        { offer_id: 2001, source: 'involve', provider_offer_id: 1001 },
        { offer_id: 2001, provider_offer_id: 2001, cashback_allowed: true },
        {
          offer_id: 3001,
          source: 'involve',
          provider_offer_id: 4635,
          cashback_allowed: false,
        },
        {
          offer_id: 5002,
          source: 'involve',
          provider_offer_id: 9100,
          cashback_allowed: false,
        },
        {
          offer_id: 6001,
          source: 'involve',
          provider_offer_id: '6100',
          cashback_allowed: false,
        },
        { offer_id: 1732, source: 'involve', cashback_allowed: false },
        { offer_id: 1732, source: null, cashback_allowed: false },
        { offer_id: 777, source: 'accesstrade', cashback_allowed: false },
        { offer_id: 4648, source: 'involve', cashback_allowed: true },
        {
          offer_id: 5555,
          source: 'involve',
          provider_offer_id: 4648,
          cashback_allowed: false,
        },
        { offer_id: 3337, cashback_allowed: false },
        { offer_id: 7001, source: 'involve', provider_offer_id: '7100' },
        { offer_id: 7100, source: 'involve', cashback_allowed: false },
      ]);
      await brands.collection.insertMany([
        {
          _id: new Types.ObjectId(BRAND_SHOWN),
          brand_name: '  Shopee Official  ',
          brand_slug: 'shopee-official',
        },
        {
          _id: new Types.ObjectId(BRAND_SECOND),
          brand_name: 'Lazada',
          brand_slug: 'lazada',
          disabled: false,
        },
        {
          _id: new Types.ObjectId(BRAND_DISABLED),
          brand_name: 'Hidden Shop',
          brand_slug: 'hidden-shop',
          disabled: true,
        },
        {
          _id: new Types.ObjectId(BRAND_BLANK),
          brand_name: '   ',
          brand_slug: 'blank-name',
          disabled: false,
        },
        {
          _id: new Types.ObjectId(BRAND_NULL_DISABLED),
          brand_name: 'Watsons',
          brand_slug: 'watsons',
          disabled: null,
        },
        {
          _id: new Types.ObjectId(BRAND_UNLINKED),
          brand_name: 'Not Linked',
          brand_slug: 'not-linked',
          disabled: false,
        },
        {
          _id: new Types.ObjectId(BRAND_NO_NAME),
          brand_slug: 'no-name',
        },
      ]);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    it('records the cashback answers and the brand names', async () => {
      await replay(
        '01-programme-missing',
        'assertInvolveProgrammeAllowsCashback:9999',
        () => caught(() => assertInvolveProgrammeAllowsCashback(offers, 9999)),
      );
      await replay(
        '02-programme-flagged',
        'assertInvolveProgrammeAllowsCashback:1001',
        () => caught(() => assertInvolveProgrammeAllowsCashback(offers, 1001)),
      );
      await replay(
        '03-programme-yes',
        'assertInvolveProgrammeAllowsCashback:1002',
        () => caught(() => assertInvolveProgrammeAllowsCashback(offers, 1002)),
      );
      await replay(
        '04-programme-unanswered',
        'assertInvolveProgrammeAllowsCashback:1003',
        () => caught(() => assertInvolveProgrammeAllowsCashback(offers, 1003)),
      );
      await replay(
        '05-programme-null',
        'assertInvolveProgrammeAllowsCashback:1004',
        () => caught(() => assertInvolveProgrammeAllowsCashback(offers, 1004)),
      );
      await replay(
        '06-programme-other-networks',
        'assertInvolveProgrammeAllowsCashback:1005',
        () => caught(() => assertInvolveProgrammeAllowsCashback(offers, 1005)),
      );
      await replay(
        '07-card-wraps-flagged-programme',
        'assertInvolveCardAllowsCashback:2001',
        () => caught(() => assertInvolveCardAllowsCashback(offers, 2001)),
      );
      await replay(
        '08-card-own-row-flagged',
        'assertInvolveCardAllowsCashback:3001',
        () => caught(() => assertInvolveCardAllowsCashback(offers, 3001)),
      );
      await replay(
        '09-wrapped-programme-forbids',
        'assertInvolveWrappedProgrammeAllowsCashback:9100',
        () =>
          caught(() =>
            assertInvolveWrappedProgrammeAllowsCashback(offers, 9100),
          ),
      );
      await replay(
        '10-programme-forbids-by-offer-id',
        'involveProgrammeForbidsCashback:1001',
        () => caught(() => involveProgrammeForbidsCashback(offers, 1001)),
      );
      await replay(
        '11-programme-forbids-by-provider-id',
        'involveProgrammeForbidsCashback:9100',
        () => caught(() => involveProgrammeForbidsCashback(offers, 9100)),
      );
      await replay(
        '12-text-provider-id-does-not-forbid',
        'involveProgrammeForbidsCashback:6100',
        () => caught(() => involveProgrammeForbidsCashback(offers, 6100)),
      );
      await replay(
        '13-forbids-for-involve',
        'programmeForbidsCashbackFor:involve:1732',
        () =>
          caught(() => programmeForbidsCashbackFor(offers, 'involve', 1732)),
      );
      await replay(
        '14-forbids-for-accesstrade',
        'programmeForbidsCashbackFor:accesstrade:777',
        () =>
          caught(() => programmeForbidsCashbackFor(offers, 'accesstrade', 777)),
      );
      await replay(
        '15-relinked-card-does-not-forbid-programme',
        'programmeForbidsCashbackFor:involve:4648',
        () =>
          caught(() => programmeForbidsCashbackFor(offers, 'involve', 4648)),
      );
      await replay(
        '16-other-network-does-not-count',
        'programmeForbidsCashbackFor:optimise:1732',
        () =>
          caught(() => programmeForbidsCashbackFor(offers, 'optimise', 1732)),
      );
      await replay(
        '17-invalid-id-reads-nothing',
        'programmeForbidsCashbackFor:involve:abc',
        () =>
          caught(() => programmeForbidsCashbackFor(offers, 'involve', 'abc')),
      );
      await replay(
        '18-store-down-exists',
        'involveProgrammeForbidsCashback:store-down',
        () =>
          caught(() =>
            involveProgrammeForbidsCashback(storeDownOffer() as never, 1001),
          ),
      );
      await replay('19-brand-names', 'loadLinkedBrandNames', () =>
        caught(async () =>
          entries(
            await loadLinkedBrandNames(brands, [
              { brand_id: BRAND_SHOWN },
              { brand_id: BRAND_SECOND },
              { brand_id: BRAND_DISABLED },
              { brand_id: BRAND_BLANK },
              { brand_id: BRAND_NULL_DISABLED },
              { brand_id: BRAND_NO_NAME },
              { brand_id: 'not-an-id' },
              { brand_id: null },
              null,
            ]),
          ),
        ),
      );
      await replay(
        '20-brand-names-no-query',
        'loadLinkedBrandNames:empty',
        () =>
          caught(async () => entries(await loadLinkedBrandNames(brands, [{}]))),
      );
      await replay(
        '21-brand-names-store-down',
        'loadLinkedBrandNames:store-down',
        () =>
          caught(async () =>
            entries(
              await loadLinkedBrandNames(storeDownBrand() as never, [
                { brand_id: BRAND_SHOWN },
              ]),
            ),
          ),
      );
      await replay(
        '22-brand-names-none-found',
        'loadLinkedBrandNames:unknown',
        () =>
          caught(async () =>
            entries(
              await loadLinkedBrandNames(brands, [{ brand_id: BRAND_UNKNOWN }]),
            ),
          ),
      );
      await replay(
        '23-card-wraps-flagged-programme-stored-as-text',
        'assertInvolveCardAllowsCashback:7001',
        () => caught(() => assertInvolveCardAllowsCashback(offers, 7001)),
      );
      await replay(
        '24-card-allowed',
        'assertInvolveCardAllowsCashback:1002',
        () => caught(() => assertInvolveCardAllowsCashback(offers, 1002)),
      );
      await replay(
        '25-id-as-numeric-text-reads',
        'programmeForbidsCashbackFor:involve:text-1732',
        () =>
          caught(() =>
            programmeForbidsCashbackFor(offers, 'involve', ' 1732 '),
          ),
      );
      await replay(
        '26-legacy-row-counts-for-involve-only',
        'programmeForbidsCashbackFor:3337',
        async () => ({
          involve: await caught(() =>
            programmeForbidsCashbackFor(offers, 'involve', 3337),
          ),
          manual: await caught(() =>
            programmeForbidsCashbackFor(offers, 'manual', 3337),
          ),
        }),
      );
      await replay(
        '27-non-positive-and-fractional-ids-read-nothing',
        'programmeForbidsCashbackFor:0,-5,1.5',
        async () => ({
          zero: await caught(() =>
            programmeForbidsCashbackFor(offers, 'involve', 0),
          ),
          negative: await caught(() =>
            programmeForbidsCashbackFor(offers, 'involve', -5),
          ),
          fractional: await caught(() =>
            programmeForbidsCashbackFor(offers, 'involve', 1.5),
          ),
        }),
      );
    });
  },
);

/**
 * Every driver command against `collections` during one recorded step, whole
 * and in the order the keys were sent, as a string. A `Map` (the driver's own
 * `sort`) is read in its order, an ObjectId and a date keep their type, and an
 * `undefined` field is kept as a marker instead of vanishing.
 */
function exactCommandLog(
  connection: () => Connection,
  collections: readonly string[],
): EffectSource {
  const seen: string[] = [];
  const names = new Set(collections);
  const dropped = new Set(['lsid', 'txnNumber', '$clusterTime', '$db']);
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const target = event.command[event.commandName];
        if (typeof target !== 'string' || !names.has(target)) return;
        const kept: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(event.command)) {
          if (!dropped.has(key)) kept[key] = value;
        }
        seen.push(JSON.stringify(exact(kept)));
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

function exact(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value].map(([key, inner]) => [String(key), exact(inner)]),
    );
  }
  if (Array.isArray(value)) return value.map(exact);
  if (value !== null && typeof value === 'object') {
    const bson = value as { _bsontype?: string; toHexString?: () => string };
    if (
      bson._bsontype === 'ObjectId' &&
      typeof bson.toHexString === 'function'
    ) {
      return { $oid: bson.toHexString() };
    }
    if (typeof bson._bsontype === 'string') {
      return { $bson: bson._bsontype, value: String(value) };
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, exact(inner)]),
    );
  }
  return value;
}

function entries(names: LinkedBrandNames): [string, string][] {
  return [...names.entries()].sort((left, right) => {
    if (left[0] < right[0]) return -1;
    if (left[0] > right[0]) return 1;
    return 0;
  });
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    const value = await run();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    if (error instanceof HttpException) {
      return {
        ok: false,
        name: error.constructor.name,
        status: error.getStatus(),
        response: error.getResponse(),
      };
    }
    return {
      ok: false,
      name: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function storeDownOffer(): { exists: () => Promise<never> } {
  return {
    exists: () => Promise.reject(new Error('store down')),
  };
}

function storeDownBrand(): {
  find: () => { select: () => { lean: () => Promise<never> } };
} {
  return {
    find: () => ({
      select: () => ({
        lean: () => Promise.reject(new Error('store down')),
      }),
    }),
  };
}
