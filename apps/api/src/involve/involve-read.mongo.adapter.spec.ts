import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import { OfferCashbackAllowedPort } from '../offer/offer-cashback-allowed.port';
import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import type { MemberConversionRead } from './involve-read.port';

/**
 * #6465 Parts 4, 5a and 5b: the commands `MongoInvolveReadAdapter` sends, pinned
 * without a database. CI runs this file. The contract (`involve-read.port.contract.*`)
 * pins what each read answers; this file pins what it sends, which no answer
 * can show: a stage that changes no row of a small fixture, a projection a
 * fake ignores, a read as documents against a read as plain rows.
 *
 * The member's conversion pipeline is compared with the one recorded from
 * `main` before the move, in steps 95 and 96 of the admin route recordings
 * (`test-support/recorded/involve-admin/`). The recording holds all nine
 * stages as the driver received them, so a changed stage, field, key or order
 * fails here. The two recordings are the paid-only facts off and on.
 */

const RECORDED = path.join(__dirname, '../test-support/recorded/involve-admin');

/** The one aggregation on `conversions` the recorded step sent. */
function recordedPipeline(file: string): unknown {
  const recording = JSON.parse(readFileSync(path.join(RECORDED, file), 'utf8'));
  const sent = (
    recording.effects.commands as { op: string; collection: string }[]
  ).filter(
    (command) =>
      command.op === 'aggregate' && command.collection === 'conversions',
  ) as unknown as { pipeline: unknown }[];
  expect(sent).toHaveLength(1);
  return sent[0].pipeline;
}

/** What the driver would receive, in the form the recordings keep. */
function summarized(pipeline: unknown): unknown {
  const [row] = summarizeMongoCommand('aggregate', {
    aggregate: 'conversions',
    pipeline,
  }) as { pipeline: unknown }[];
  return row.pipeline;
}

const MEMBER = '0fa100000000000000000001';
const READ: MemberConversionRead = {
  feeSystemPercent: 30,
  feeMaxCap: 1000,
  maxCapEnforceFrom: new Date('2026-01-01T00:00:00.000Z'),
  paidOnlyFacts: false,
};

/** A model whose aggregation answers `rows` and remembers what it was sent. */
function conversionModel(rows: unknown[] = []) {
  const exec = jest.fn().mockResolvedValue(rows);
  const aggregate = jest.fn((_pipeline: unknown) => ({ exec }));
  return { aggregate, exec };
}

const adapterOf = (models: {
  offer?: unknown;
  conversion?: unknown;
  feeRate?: unknown;
  involveShop?: unknown;
  deeplink?: unknown;
}) =>
  new MongoInvolveReadAdapter(
    (models.offer ?? {}) as never,
    (models.conversion ?? {}) as never,
    (models.feeRate ?? {}) as never,
    (models.involveShop ?? {}) as never,
    (models.deeplink ?? {}) as never,
  );

describe('MongoInvolveReadAdapter commands (#6465 Part 4)', () => {
  let upsizeFrom: string | undefined;

  beforeAll(() => {
    // `buildConversionPayoutStages` reads it when it is not passed one, and
    // the recordings were made with it unset.
    upsizeFrom = process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
    delete process.env.UPSIZE_MAX_CAP_ENFORCE_FROM;
  });

  afterAll(() => {
    if (upsizeFrom !== undefined) {
      process.env.UPSIZE_MAX_CAP_ENFORCE_FROM = upsizeFrom;
    }
  });

  describe('listOfferCategories', () => {
    it('sends find with the empty filter, selects categories, and reads documents', async () => {
      const calls: string[] = [];
      const offer = {
        find: (filter: unknown) => {
          calls.push(`find ${JSON.stringify(filter)}`);
          return {
            select: (fields: unknown) => {
              calls.push(`select ${JSON.stringify(fields)}`);
              return {
                exec: async () => {
                  calls.push('exec');
                  return [{ categories: 'Fashion' }];
                },
              };
            },
          };
        },
      };

      const rows = await adapterOf({ offer }).listOfferCategories();

      // `lean`, `sort`, `limit` and `maxTimeMS` are not on the chain, so a
      // call to any of them would have thrown.
      expect(calls).toEqual(['find {}', 'select "categories"', 'exec']);
      expect(rows).toStrictEqual([{ categories: 'Fashion' }]);
    });

    it('answers a row with no categories key for a document that has none', async () => {
      const offer = {
        find: () => ({
          select: () => ({
            exec: async () => [{ _id: 'a' }, { categories: '' }],
          }),
        }),
      };

      await expect(
        adapterOf({ offer }).listOfferCategories(),
      ).resolves.toStrictEqual([{}, { categories: '' }]);
    });
  });

  describe('findDuplicateOfferIds', () => {
    it('sends the three-stage aggregation, group then match then sort, and awaits it', async () => {
      const aggregate = jest.fn().mockResolvedValue([{ _id: 5116, count: 3 }]);

      const rows = await adapterOf({
        offer: { aggregate },
      }).findDuplicateOfferIds();

      expect(aggregate).toHaveBeenCalledTimes(1);
      expect(aggregate.mock.calls[0]).toStrictEqual([
        [
          { $group: { _id: '$offer_id', count: { $sum: 1 } } },
          { $match: { count: { $gt: 1 } } },
          { $sort: { count: -1 } },
        ],
      ]);
      expect(rows).toStrictEqual([{ _id: 5116, count: 3 }]);
    });
  });

  describe('findFeeRate', () => {
    it('sends findOne with no argument, reads a document, and answers the two fee fields', async () => {
      const exec = jest.fn().mockResolvedValue({
        _id: 'x',
        system: 30,
        max_cap: 1000,
        store: 10,
      });
      const findOne = jest.fn(() => ({ exec }));

      const fee = await adapterOf({ feeRate: { findOne } }).findFeeRate();

      expect(findOne.mock.calls).toEqual([[]]);
      expect(exec).toHaveBeenCalledTimes(1);
      expect(fee).toStrictEqual({ system: 30, max_cap: 1000 });
    });

    it('answers null when no row is stored', async () => {
      const findOne = () => ({ exec: async () => null });

      await expect(
        adapterOf({ feeRate: { findOne } }).findFeeRate(),
      ).resolves.toBeNull();
    });
  });

  describe('listMemberConversions', () => {
    it('sends the nine stages, in this order', async () => {
      const model = conversionModel();

      await adapterOf({ conversion: model }).listMemberConversions(
        MEMBER,
        READ,
      );

      const pipeline = model.aggregate.mock.calls[0] as unknown as [
        Record<string, unknown>[],
      ];
      expect(pipeline[0].map((stage) => Object.keys(stage)[0])).toEqual([
        '$match',
        '$addFields',
        '$addFields',
        '$lookup',
        '$unwind',
        '$addFields',
        '$addFields',
        '$project',
        '$sort',
      ]);
      expect(model.aggregate).toHaveBeenCalledTimes(1);
      expect(model.exec).toHaveBeenCalledTimes(1);
    });

    it('sends the pipeline recorded from main with the paid-only facts off', async () => {
      const model = conversionModel();

      await adapterOf({ conversion: model }).listMemberConversions(
        MEMBER,
        READ,
      );

      expect(summarized(model.aggregate.mock.calls[0][0])).toStrictEqual(
        recordedPipeline('95-conversion-all-found.json'),
      );
    });

    it('sends the pipeline recorded from main with the paid-only facts on', async () => {
      const model = conversionModel();

      await adapterOf({ conversion: model }).listMemberConversions(MEMBER, {
        ...READ,
        paidOnlyFacts: true,
      });

      expect(summarized(model.aggregate.mock.calls[0][0])).toStrictEqual(
        recordedPipeline('96-conversion-all-paid-only-on.json'),
      );
    });

    it('builds the scope from the member id it was given', async () => {
      const model = conversionModel();

      await adapterOf({ conversion: model }).listMemberConversions(
        MEMBER,
        READ,
      );

      const [match] = model.aggregate.mock.calls[0][0] as unknown as [
        {
          $match: { $or: [{ user_id: Types.ObjectId }, { aff_sub1: string }] };
        },
      ];
      expect(match.$match.$or[0].user_id).toEqual(new Types.ObjectId(MEMBER));
      expect(match.$match.$or[1].aff_sub1).toBe(`user_id:${MEMBER}`);
    });

    it('answers each row with its id as hex and every other field as stored', async () => {
      const when = new Date('2026-11-05T05:00:00.000Z');
      const model = conversionModel([
        { _id: new Types.ObjectId(MEMBER), conversion_id: 7, when },
      ]);

      const rows = await adapterOf({ conversion: model }).listMemberConversions(
        MEMBER,
        READ,
      );

      expect(rows).toStrictEqual([{ _id: MEMBER, conversion_id: 7, when }]);
      expect(Object.keys(rows[0])).toEqual(['_id', 'conversion_id', 'when']);
    });

    it('passes a row that has no id on as it is', async () => {
      const row = { conversion_id: 7 };
      const model = conversionModel([row]);

      const rows = await adapterOf({ conversion: model }).listMemberConversions(
        MEMBER,
        READ,
      );

      expect(rows).toStrictEqual([{ conversion_id: 7 }]);
    });

    it('throws for an id that is not an ObjectId before it sends anything', async () => {
      const model = conversionModel();

      await expect(
        adapterOf({ conversion: model }).listMemberConversions(
          'not-an-object-id',
          READ,
        ),
      ).rejects.toThrow();
      expect(model.aggregate).not.toHaveBeenCalled();
    });
  });

  describe('store failures and logging', () => {
    /** Text of the member's own, in a row and in an error, that must never reach a log. */
    const MEMBER_TEXT = 'member text that must never be logged';
    const down = new Error(`store down ${MEMBER_TEXT}`);
    const failing = () => {
      const rejected = () => Promise.reject(down);
      return {
        offer: {
          find: () => ({ select: () => ({ exec: rejected }) }),
          aggregate: rejected,
        },
        conversion: { aggregate: () => ({ exec: rejected }) },
        feeRate: { findOne: () => ({ exec: rejected }) },
      };
    };

    it('rethrows the store error of each read unchanged', async () => {
      const adapter = adapterOf(failing());

      await expect(adapter.listOfferCategories()).rejects.toBe(down);
      await expect(adapter.findDuplicateOfferIds()).rejects.toBe(down);
      await expect(adapter.findFeeRate()).rejects.toBe(down);
      await expect(adapter.listMemberConversions(MEMBER, READ)).rejects.toBe(
        down,
      );
    });

    it('logs nothing at any level, on any channel, whether a read works or fails', async () => {
      const capture = captureEveryLog();
      try {
        // The reads work on rows that hold the member's text, and fail with an
        // error that holds it.
        const ok = adapterOf({
          offer: {
            find: () => ({
              select: () => ({
                exec: async () => [{ categories: MEMBER_TEXT }],
              }),
            }),
            aggregate: async () => [{ _id: 1, count: 2 }],
          },
          conversion: conversionModel([
            {
              _id: new Types.ObjectId(MEMBER),
              aff_sub1: `user_id:${MEMBER}`,
              affiliate_remarks: MEMBER_TEXT,
            },
          ]),
          feeRate: {
            findOne: () => ({
              exec: async () => ({ system: 30, max_cap: 1000 }),
            }),
          },
        });
        await ok.listOfferCategories();
        await ok.findDuplicateOfferIds();
        await ok.findFeeRate();
        await ok.listMemberConversions(MEMBER, READ);
        const broken = adapterOf(failing());
        await broken.listOfferCategories().catch(() => undefined);
        await broken.findDuplicateOfferIds().catch(() => undefined);
        await broken.findFeeRate().catch(() => undefined);
        await broken.listMemberConversions(MEMBER, READ).catch(() => undefined);

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
        expect(capture.dump()).not.toContain(MEMBER_TEXT);
        expect(capture.dump()).toBe('');
      } finally {
        capture.restore();
      }
    });
  });
});

/**
 * A model for the plain-row reads of Part 5a. It remembers every call on the
 * chain, in order, and answers `row` from `lean()`. `exec` is not on the chain
 * (the services awaited the query itself), and `select` leads only to `lean`,
 * so a read that dropped `lean`, added `exec`, or moved its projection from
 * `findOne`'s second argument to `select` (or the other way) sends a different
 * list of calls and fails.
 */
function plainRows(row: unknown) {
  const calls: unknown[][] = [];
  const settle = () => {
    calls.push(['lean']);
    return Promise.resolve(row);
  };
  const model = {
    findOne: (...args: unknown[]) => {
      calls.push(['findOne', ...args]);
      return {
        select: (fields: unknown) => {
          calls.push(['select', fields]);
          return { lean: settle };
        },
        lean: settle,
      };
    },
  };
  return { model, calls };
}

/**
 * What the model was sent, compared two ways: by value and type
 * (`toStrictEqual`: an `ObjectId` is not its hex, a `Date` is not its text),
 * and by the text of the calls, which keeps the order of every key.
 */
function expectSent(actual: unknown[][], expected: unknown[][]): void {
  expect(actual).toStrictEqual(expected);
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
}

/** The catalogue's liveness rule, as the services sent it (written out, not imported). */
const LIVE_FILTER = {
  disabled: { $ne: true },
  status: { $nin: ['pending_review', 'rejected'] },
  partner_availability: { $ne: 'unavailable' },
  cashback_allowed: { $ne: false },
};

const OBJECT_ID = new Types.ObjectId('0fb100000000000000000001');

describe('MongoInvolveReadAdapter click preflight commands (#6465 Part 5a)', () => {
  describe('findLegacyMintOffer', () => {
    const SELECT =
      'source offer_id merchant_id preview_url tracking_link merchant_domains';

    it('sends findOne with the legacy-source $or, the two ids and the liveness rule in this key order, selects six fields, and reads plain rows', async () => {
      const { model, calls } = plainRows(null);

      await adapterOf({ offer: model }).findLegacyMintOffer(7001, 8001);

      expectSent(calls, [
        [
          'findOne',
          {
            $or: [{ source: 'involve' }, { source: { $exists: false } }],
            offer_id: 7001,
            merchant_id: 8001,
            ...LIVE_FILTER,
          },
        ],
        ['select', SELECT],
        ['lean'],
      ]);
    });

    it('answers the five fields the checks read, and leaves out the id, the source and every other stored field', async () => {
      const { model } = plainRows({
        _id: OBJECT_ID,
        source: 'involve',
        offer_id: 7001,
        merchant_id: 8001,
        preview_url: 'https://shop.example/',
        tracking_link: 'https://track.example/7001',
        merchant_domains: ['shop.example'],
        offer_name: 'never read',
      });

      const found = await adapterOf({ offer: model }).findLegacyMintOffer(
        7001,
        8001,
      );

      expect(found).toStrictEqual({
        offer_id: 7001,
        merchant_id: 8001,
        preview_url: 'https://shop.example/',
        tracking_link: 'https://track.example/7001',
        merchant_domains: ['shop.example'],
      });
      expect(Object.keys(found!)).toEqual([
        'offer_id',
        'merchant_id',
        'preview_url',
        'tracking_link',
        'merchant_domains',
      ]);
    });

    it('answers null when no row matches, and a row with no key for a field the stored row lacks', async () => {
      await expect(
        adapterOf({ offer: plainRows(null).model }).findLegacyMintOffer(1, 2),
      ).resolves.toBeNull();
      await expect(
        adapterOf({
          offer: plainRows({ _id: OBJECT_ID, offer_id: 7001 }).model,
        }).findLegacyMintOffer(7001, 8001),
      ).resolves.toStrictEqual({ offer_id: 7001 });
    });
  });

  describe('findXtraOffer', () => {
    const PROJECTION = '_id offer_id merchant_id offer_name offer_name_display';

    it('sends findOne with the id, the Involve source and the liveness rule, projects five fields through findOne, and reads plain rows', async () => {
      const { model, calls } = plainRows(null);

      await adapterOf({ offer: model }).findXtraOffer(7001);

      expectSent(calls, [
        [
          'findOne',
          { offer_id: 7001, source: 'involve', ...LIVE_FILTER },
          PROJECTION,
        ],
        ['lean'],
      ]);
    });

    it('answers the id as hex and the three fields the click reads, and leaves out offer_id', async () => {
      const { model } = plainRows({
        _id: OBJECT_ID,
        offer_id: 7001,
        merchant_id: 8001,
        offer_name: 'Shop',
        offer_name_display: 'Shop Display',
      });

      const found = await adapterOf({ offer: model }).findXtraOffer(7001);

      expect(found).toStrictEqual({
        _id: '0fb100000000000000000001',
        merchant_id: 8001,
        offer_name: 'Shop',
        offer_name_display: 'Shop Display',
      });
      expect(Object.keys(found!)).toEqual([
        '_id',
        'merchant_id',
        'offer_name',
        'offer_name_display',
      ]);
    });

    it('answers null when no row matches, and leaves out a field the stored row lacks', async () => {
      await expect(
        adapterOf({ offer: plainRows(null).model }).findXtraOffer(1),
      ).resolves.toBeNull();
      await expect(
        adapterOf({
          offer: plainRows({ _id: OBJECT_ID, offer_id: 7001 }).model,
        }).findXtraOffer(7001),
      ).resolves.toStrictEqual({ _id: '0fb100000000000000000001' });
    });
  });

  describe('findActiveXtraShop', () => {
    const NOW = new Date('2026-11-18T05:00:00.000Z');

    it('sends findOne with the shop source, shopId, the offer as an ObjectId, active, and the three-branch periodEnd $or in this key order', async () => {
      const { model, calls } = plainRows(null);

      await adapterOf({ involveShop: model }).findActiveXtraShop({
        offerId: '0fb100000000000000000001',
        shopId: 11,
        now: NOW,
      });

      expectSent(calls, [
        [
          'findOne',
          {
            source: 'involve_shopeextra',
            shopId: 11,
            offerId: OBJECT_ID,
            active: true,
            $or: [
              { periodEnd: null },
              { periodEnd: { $exists: false } },
              { periodEnd: { $gte: NOW } },
            ],
          },
          'trackingLink shopName',
        ],
        ['lean'],
      ]);
    });

    it('sends the now it was given, and not a clock of its own', async () => {
      const { model, calls } = plainRows(null);
      const later = new Date('2031-01-01T00:00:00.000Z');

      await adapterOf({ involveShop: model }).findActiveXtraShop({
        offerId: '0fb100000000000000000001',
        shopId: 11,
        now: later,
      });

      const filter = calls[0][1] as {
        $or: [unknown, unknown, { periodEnd: { $gte: Date } }];
      };
      expect(filter.$or[2].periodEnd.$gte).toBe(later);
    });

    it('answers the link and the name and nothing else, and null when no shop matches', async () => {
      const read = {
        offerId: '0fb100000000000000000001',
        shopId: 11,
        now: NOW,
      };

      await expect(
        adapterOf({
          involveShop: plainRows({
            _id: OBJECT_ID,
            trackingLink: 'https://track.example/shop/11',
            shopName: 'Shop 11',
          }).model,
        }).findActiveXtraShop(read),
      ).resolves.toStrictEqual({
        trackingLink: 'https://track.example/shop/11',
        shopName: 'Shop 11',
      });
      await expect(
        adapterOf({ involveShop: plainRows(null).model }).findActiveXtraShop(
          read,
        ),
      ).resolves.toBeNull();
      await expect(
        adapterOf({
          involveShop: plainRows({ _id: OBJECT_ID, shopName: 'Only' }).model,
        }).findActiveXtraShop(read),
      ).resolves.toStrictEqual({ shopName: 'Only' });
    });

    it('throws for an offer id that is not an ObjectId before it sends anything', async () => {
      const { model, calls } = plainRows(null);

      await expect(
        adapterOf({ involveShop: model }).findActiveXtraShop({
          offerId: 'not-an-object-id',
          shopId: 11,
          now: NOW,
        }),
      ).rejects.toThrow();
      expect(calls).toEqual([]);
    });
  });

  describe('findManualOffer', () => {
    const PROJECTION =
      'offer_id merchant_id tracking_link provider_offer_id provider_merchant_id tracking_period_mode tracking_days confirm_days validation_terms flow_type max_cap currency updatedAt';

    it('sends findOne with the id, the manual source, an approved status, and the two switches in this key order, projects thirteen fields through findOne, and reads plain rows', async () => {
      const { model, calls } = plainRows(null);

      await adapterOf({ offer: model }).findManualOffer(7001);

      expectSent(calls, [
        [
          'findOne',
          {
            offer_id: 7001,
            source: 'manual',
            status: 'approved',
            disabled: { $ne: true },
            cashback_allowed: { $ne: false },
          },
          PROJECTION,
        ],
        ['lean'],
      ]);
    });

    it('answers the twelve fields the activation reads, as stored, and leaves out the id and offer_id', async () => {
      const when = new Date('2026-11-01T00:00:00.000Z');
      const stored = {
        _id: OBJECT_ID,
        offer_id: 7001,
        merchant_id: 8001,
        tracking_link: 'https://track.example/7001',
        provider_offer_id: 9001,
        provider_merchant_id: 9101,
        tracking_period_mode: 'manual',
        tracking_days: '30',
        confirm_days: 45,
        validation_terms: 60,
        flow_type: 'two_step',
        max_cap: 800,
        currency: 'THB',
        updatedAt: when,
      };

      const found = await adapterOf({
        offer: plainRows(stored).model,
      }).findManualOffer(7001);

      const { _id, offer_id, ...expected } = stored;
      void _id;
      void offer_id;
      expect(found).toStrictEqual(expected);
      expect(Object.keys(found!)).toEqual(Object.keys(expected));
    });

    it('answers null when no row matches, and leaves out a field the stored row lacks', async () => {
      await expect(
        adapterOf({ offer: plainRows(null).model }).findManualOffer(1),
      ).resolves.toBeNull();
      await expect(
        adapterOf({
          offer: plainRows({ _id: OBJECT_ID, max_cap: 5 }).model,
        }).findManualOffer(1),
      ).resolves.toStrictEqual({ max_cap: 5 });
    });
  });

  describe('findFeeMaxCap', () => {
    it('sends findOne with the empty filter and max_cap, and reads plain rows (not findOne() with no argument, which findFeeRate sends)', async () => {
      const { model, calls } = plainRows(null);

      await adapterOf({ feeRate: model }).findFeeMaxCap();

      expectSent(calls, [['findOne', {}, 'max_cap'], ['lean']]);
    });

    it('answers the Max cap alone, null when no row is stored, and no key when the row has none', async () => {
      await expect(
        adapterOf({
          feeRate: plainRows({ _id: OBJECT_ID, max_cap: 1000, system: 30 })
            .model,
        }).findFeeMaxCap(),
      ).resolves.toStrictEqual({ max_cap: 1000 });
      await expect(
        adapterOf({ feeRate: plainRows(null).model }).findFeeMaxCap(),
      ).resolves.toBeNull();
      await expect(
        adapterOf({
          feeRate: plainRows({ _id: OBJECT_ID, system: 30 }).model,
        }).findFeeMaxCap(),
      ).resolves.toStrictEqual({});
    });
  });

  describe('findMintOffer', () => {
    const PROJECTION =
      'offer_id merchant_id offer_name preview_url tracking_link provider_offer_id provider_merchant_id consecutive_mint_failures mint_circuit_last_failure_at';

    it('sends findOne with the id, the Involve-or-null source, the liveness rule without the availability clause, and the circuit availability $or, in this key order', async () => {
      const { model, calls } = plainRows(null);

      await adapterOf({ offer: model }).findMintOffer(7001);

      expectSent(calls, [
        [
          'findOne',
          {
            offer_id: 7001,
            source: { $in: ['involve', null] },
            disabled: { $ne: true },
            status: { $nin: ['pending_review', 'rejected'] },
            cashback_allowed: { $ne: false },
            $or: [
              { partner_availability: { $ne: 'unavailable' } },
              {
                partner_hidden_reason: 'mint_failures',
                consecutive_mint_failures: { $gte: 10 },
              },
            ],
          },
          PROJECTION,
        ],
        ['lean'],
      ]);
    });

    it('answers the id as hex and the nine fields the mint reads, as stored', async () => {
      const failedAt = new Date('2026-11-17T01:00:00.000Z');
      const stored = {
        _id: OBJECT_ID,
        offer_id: 7001,
        merchant_id: 8001,
        offer_name: 'Shop',
        preview_url: 'https://shop.example/',
        tracking_link: 'https://track.example/7001',
        provider_offer_id: 9001,
        provider_merchant_id: 9101,
        consecutive_mint_failures: 2,
        mint_circuit_last_failure_at: failedAt,
      };

      const found = await adapterOf({
        offer: plainRows(stored).model,
      }).findMintOffer(7001);

      expect(found).toStrictEqual({
        ...stored,
        _id: '0fb100000000000000000001',
      });
      expect(Object.keys(found!)).toEqual(Object.keys(stored));
    });

    it('answers null when no row matches, keeps a null failure time, and leaves out a field the stored row lacks', async () => {
      await expect(
        adapterOf({ offer: plainRows(null).model }).findMintOffer(1),
      ).resolves.toBeNull();
      await expect(
        adapterOf({
          offer: plainRows({
            _id: OBJECT_ID,
            offer_id: 7001,
            mint_circuit_last_failure_at: null,
          }).model,
        }).findMintOffer(7001),
      ).resolves.toStrictEqual({
        _id: '0fb100000000000000000001',
        offer_id: 7001,
        mint_circuit_last_failure_at: null,
      });
    });
  });

  describe('involveOfferRowExists', () => {
    it('sends findOne with the id and the Involve-or-null source alone, projects _id through findOne, and reads plain rows', async () => {
      const { model, calls } = plainRows(null);

      await adapterOf({ offer: model }).involveOfferRowExists(7001);

      expectSent(calls, [
        [
          'findOne',
          { offer_id: 7001, source: { $in: ['involve', null] } },
          '_id',
        ],
        ['lean'],
      ]);
    });

    it('answers true for any row and false for none', async () => {
      await expect(
        adapterOf({
          offer: plainRows({ _id: OBJECT_ID }).model,
        }).involveOfferRowExists(7001),
      ).resolves.toBe(true);
      await expect(
        adapterOf({ offer: plainRows(null).model }).involveOfferRowExists(7001),
      ).resolves.toBe(false);
    });
  });

  describe('store failures and logging', () => {
    const MEMBER_TEXT = 'member text that must never be logged';
    const down = new Error(`store down ${MEMBER_TEXT}`);
    const refusing = () => {
      const rejected = () => Promise.reject(down);
      const query = { select: () => ({ lean: rejected }), lean: rejected };
      return { findOne: () => query };
    };
    const adapters = () =>
      adapterOf({
        offer: refusing(),
        feeRate: refusing(),
        involveShop: refusing(),
      });
    const SHOP_READ = {
      offerId: '0fb100000000000000000001',
      shopId: 11,
      now: new Date('2026-11-18T05:00:00.000Z'),
    };

    it('rethrows the store error of each read unchanged, and answers no null, no false and no empty row', async () => {
      const adapter = adapters();

      await expect(adapter.findLegacyMintOffer(1, 2)).rejects.toBe(down);
      await expect(adapter.findXtraOffer(1)).rejects.toBe(down);
      await expect(adapter.findActiveXtraShop(SHOP_READ)).rejects.toBe(down);
      await expect(adapter.findManualOffer(1)).rejects.toBe(down);
      await expect(adapter.findFeeMaxCap()).rejects.toBe(down);
      await expect(adapter.findMintOffer(1)).rejects.toBe(down);
      await expect(adapter.involveOfferRowExists(1)).rejects.toBe(down);
    });

    it('logs nothing at any level, on any channel, whether a read works or fails', async () => {
      const capture = captureEveryLog();
      try {
        const rowWithText = {
          _id: OBJECT_ID,
          offer_id: 7001,
          merchant_id: 8001,
          offer_name: MEMBER_TEXT,
          trackingLink: MEMBER_TEXT,
          shopName: MEMBER_TEXT,
          tracking_link: MEMBER_TEXT,
        };
        const ok = adapterOf({
          offer: plainRows(rowWithText).model,
          feeRate: plainRows({ _id: OBJECT_ID, max_cap: 1000 }).model,
          involveShop: plainRows(rowWithText).model,
        });
        await ok.findLegacyMintOffer(1, 2);
        await ok.findXtraOffer(1);
        await ok.findActiveXtraShop(SHOP_READ);
        await ok.findManualOffer(1);
        await ok.findFeeMaxCap();
        await ok.findMintOffer(1);
        await ok.involveOfferRowExists(1);
        const broken = adapters();
        await broken.findLegacyMintOffer(1, 2).catch(() => undefined);
        await broken.findXtraOffer(1).catch(() => undefined);
        await broken.findActiveXtraShop(SHOP_READ).catch(() => undefined);
        await broken.findManualOffer(1).catch(() => undefined);
        await broken.findFeeMaxCap().catch(() => undefined);
        await broken.findMintOffer(1).catch(() => undefined);
        await broken.involveOfferRowExists(1).catch(() => undefined);

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
        expect(capture.dump()).not.toContain(MEMBER_TEXT);
        expect(capture.dump()).toBe('');
      } finally {
        capture.restore();
      }
    });
  });
});

/**
 * A link model whose `findOne` is awaited as it is and answers `stored` as a
 * document: an object with `toObject()` and no field of its own. A chained
 * `lean`, `exec` or `select` is recorded too, so a test sees the call the
 * service never sent.
 */
function documents(stored: Record<string, unknown> | null) {
  const calls: unknown[][] = [];
  const document =
    stored === null
      ? null
      : {
          toObject: () => {
            calls.push(['toObject']);
            return { ...stored };
          },
        };
  const model = {
    findOne: (...args: unknown[]) => {
      calls.push(['findOne', ...args]);
      const read = Promise.resolve(document);
      return Object.assign(read, {
        lean: () => {
          calls.push(['lean']);
          return Promise.resolve(stored);
        },
        exec: () => {
          calls.push(['exec']);
          return read;
        },
        select: (fields: unknown) => {
          calls.push(['select', fields]);
          return read;
        },
      });
    },
  };
  return { model, calls };
}

/** A query that runs only when it is awaited, as a Mongoose query does. */
class LazyQuery<T> implements PromiseLike<T> {
  constructor(private readonly run: () => Promise<T>) {}

  then<A = T, B = never>(
    onFulfilled?: ((value: T) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return this.run().then(onFulfilled, onRejected);
  }
}

/** An offer model for the cashback reader: each call is recorded, nothing is flagged. */
function cashbackOffers() {
  const calls: unknown[][] = [];
  const model = {
    exists: (...args: unknown[]) => {
      calls.push(['exists', ...args]);
      return Promise.resolve(null);
    },
    distinct: (...args: unknown[]) => {
      calls.push(['distinct', ...args]);
      return Promise.resolve([]);
    },
  };
  return { model, calls };
}

const LINK_MEMBER = '0fa100000000000000000001';
const LINK_ID = new Types.ObjectId('0fd100000000000000000001');
const HASH = 'a'.repeat(64);
const STAMP = new Date('2026-11-18T05:00:00.000Z');
const EXACT_READ = {
  source: 'involve',
  userId: LINK_MEMBER,
  offerId: 7001,
  merchantId: 8001,
  destinationHash: HASH,
};
const LEGACY_READ = { userId: LINK_MEMBER, offerId: 7001, merchantId: 8001 };

/** A link document as `toObject()` gives it: the default first, then the row as stored. */
const STORED_LINK = {
  click_date: [],
  _id: LINK_ID,
  offer_id: 7001,
  merchant_id: 8001,
  user_id: new Types.ObjectId(LINK_MEMBER),
  deeplink: 'https://invol.co/cached-1',
  source: 'involve',
  destination_url: 'https://shop.example.test/p/1',
  destination_hash: HASH,
  createdAt: STAMP,
  updatedAt: STAMP,
  __v: 0,
  legacy_note: 'kept from an older writer',
};

describe('MongoInvolveReadAdapter cached-destination and cashback-reader commands (#6465 Part 5b)', () => {
  describe('findExactDestination', () => {
    it('sends findOne with source, user_id as an ObjectId, offer_id, merchant_id and destination_hash in this key order and no projection, awaits it with no lean and no exec, and reads the document through toObject', async () => {
      const { model, calls } = documents(STORED_LINK);

      await adapterOf({ deeplink: model }).findExactDestination(EXACT_READ);

      expectSent(calls, [
        [
          'findOne',
          {
            source: 'involve',
            user_id: new Types.ObjectId(LINK_MEMBER),
            offer_id: 7001,
            merchant_id: 8001,
            destination_hash: HASH,
          },
        ],
        ['toObject'],
      ]);
    });

    it('answers the document whole, in the order toObject gives, with every id as hex and every date as a date', async () => {
      const found = await adapterOf({
        deeplink: documents(STORED_LINK).model,
      }).findExactDestination(EXACT_READ);

      expect(found).toStrictEqual({
        ...STORED_LINK,
        _id: LINK_ID.toHexString(),
        user_id: LINK_MEMBER,
      });
      expect(Object.keys(found!)).toEqual(Object.keys(STORED_LINK));
      expect(found?.createdAt).toBeInstanceOf(Date);
    });

    it('answers null when no row matches, and reads no document', async () => {
      const { model, calls } = documents(null);

      await expect(
        adapterOf({ deeplink: model }).findExactDestination(EXACT_READ),
      ).resolves.toBeNull();
      expect(calls.map(([name]) => name)).toEqual(['findOne']);
    });

    it('throws for a member id that is not an ObjectId, before any command', async () => {
      const { model, calls } = documents(STORED_LINK);

      await expect(
        adapterOf({ deeplink: model }).findExactDestination({
          ...EXACT_READ,
          userId: 'not-a-member-id',
        }),
      ).rejects.toThrow();
      expect(calls).toEqual([]);
    });
  });

  describe('findLegacyGeneralDestination', () => {
    it('sends findOne with user_id as an ObjectId, offer_id, merchant_id, no destination_hash and the $and of the source and destination $ors in this key order, no projection, awaited with no lean and no exec, and reads the document through toObject', async () => {
      const { model, calls } = documents(STORED_LINK);

      await adapterOf({ deeplink: model }).findLegacyGeneralDestination(
        LEGACY_READ,
      );

      expectSent(calls, [
        [
          'findOne',
          {
            user_id: new Types.ObjectId(LINK_MEMBER),
            offer_id: 7001,
            merchant_id: 8001,
            destination_hash: { $exists: false },
            $and: [
              {
                $or: [{ source: 'involve' }, { source: { $exists: false } }],
              },
              {
                $or: [
                  { destination_url: '' },
                  { destination_url: { $exists: false } },
                ],
              },
            ],
          },
        ],
        ['toObject'],
      ]);
    });

    it('answers the document whole, with every id as hex', async () => {
      const found = await adapterOf({
        deeplink: documents(STORED_LINK).model,
      }).findLegacyGeneralDestination(LEGACY_READ);

      expect(found).toStrictEqual({
        ...STORED_LINK,
        _id: LINK_ID.toHexString(),
        user_id: LINK_MEMBER,
      });
    });

    it('answers null when no row matches, and reads no document', async () => {
      const { model, calls } = documents(null);

      await expect(
        adapterOf({ deeplink: model }).findLegacyGeneralDestination(
          LEGACY_READ,
        ),
      ).resolves.toBeNull();
      expect(calls.map(([name]) => name)).toEqual(['findOne']);
    });

    it('throws for a member id that is not an ObjectId, before any command', async () => {
      const { model, calls } = documents(STORED_LINK);

      await expect(
        adapterOf({ deeplink: model }).findLegacyGeneralDestination({
          ...LEGACY_READ,
          userId: 'not-a-member-id',
        }),
      ).rejects.toThrow();
      expect(calls).toEqual([]);
    });
  });

  it('takes a link row a stand-in answers plain as it is, with its ids as hex', async () => {
    const plain = {
      findOne: jest.fn(async () => ({
        _id: LINK_ID,
        user_id: new Types.ObjectId(LINK_MEMBER),
        deeplink: 'https://invol.co/plain',
      })),
    };
    const adapter = adapterOf({ deeplink: plain });

    await expect(adapter.findExactDestination(EXACT_READ)).resolves.toEqual({
      _id: LINK_ID.toHexString(),
      user_id: LINK_MEMBER,
      deeplink: 'https://invol.co/plain',
    });
    await expect(
      adapter.findLegacyGeneralDestination(LEGACY_READ),
    ).resolves.toEqual({
      _id: LINK_ID.toHexString(),
      user_id: LINK_MEMBER,
      deeplink: 'https://invol.co/plain',
    });
  });

  describe('offerCashbackAllowedReads', () => {
    it('hands out one OfferCashbackAllowedPort on the offer model it injects, and builds it without a read', () => {
      const { model, calls } = cashbackOffers();
      const adapter = adapterOf({ offer: model });

      const reads = adapter.offerCashbackAllowedReads();

      expect(reads).toBeInstanceOf(OfferCashbackAllowedPort);
      expect(adapter.offerCashbackAllowedReads()).toBe(reads);
      expect(calls).toEqual([]);
    });

    it('sends, on that offer model, the three commands the guard sent before: two exists and one distinct, with their filters in this key order', async () => {
      const { model, calls } = cashbackOffers();
      const reads = adapterOf({ offer: model }).offerCashbackAllowedReads();

      await reads.existsFlaggedInvolveProgramme(1001);
      await reads.distinctInvolveProviderOfferIds(2001);
      await reads.existsInvolveProgrammeForbidden(9100);

      expectSent(calls, [
        [
          'exists',
          {
            offer_id: 1001,
            source: { $in: ['involve', null] },
            cashback_allowed: false,
          },
        ],
        [
          'distinct',
          'provider_offer_id',
          { offer_id: 2001, source: { $in: ['involve', null] } },
        ],
        [
          'exists',
          {
            source: { $in: ['involve', null] },
            cashback_allowed: false,
            $or: [{ offer_id: 9100 }, { provider_offer_id: 9100 }],
          },
        ],
      ]);
    });
  });

  describe('store failures and logging', () => {
    const MEMBER_TEXT = 'member text that must never be logged';
    const down = new Error(`store down ${MEMBER_TEXT}`);
    // Each read is refused only when it is awaited, as a lazy Mongoose query
    // is, so a mutant that chains a call the model lacks fails by name and
    // leaves no refused promise unhandled.
    const refusing = () => ({
      findOne: () => new LazyQuery(() => Promise.reject(down)),
      exists: () => new LazyQuery(() => Promise.reject(down)),
      distinct: () => new LazyQuery(() => Promise.reject(down)),
    });

    it('rethrows the store error of each read unchanged, and answers no null, no false and no empty list', async () => {
      const adapter = adapterOf({ offer: refusing(), deeplink: refusing() });
      const reads = adapter.offerCashbackAllowedReads();

      await expect(adapter.findExactDestination(EXACT_READ)).rejects.toBe(down);
      await expect(
        adapter.findLegacyGeneralDestination(LEGACY_READ),
      ).rejects.toBe(down);
      await expect(reads.existsFlaggedInvolveProgramme(1)).rejects.toBe(down);
      await expect(reads.distinctInvolveProviderOfferIds(1)).rejects.toBe(down);
      await expect(reads.existsInvolveProgrammeForbidden(1)).rejects.toBe(down);
    });

    it('logs nothing at any level, on any channel, whether a read works or fails', async () => {
      const capture = captureEveryLog();
      try {
        const withText = { ...STORED_LINK, deeplink: MEMBER_TEXT };
        const ok = adapterOf({
          offer: cashbackOffers().model,
          deeplink: documents(withText).model,
        });
        await ok.findExactDestination(EXACT_READ);
        await ok.findLegacyGeneralDestination(LEGACY_READ);
        await ok.offerCashbackAllowedReads().existsFlaggedInvolveProgramme(1);
        const broken = adapterOf({ offer: refusing(), deeplink: refusing() });
        await broken.findExactDestination(EXACT_READ).catch(() => undefined);
        await broken
          .findLegacyGeneralDestination(LEGACY_READ)
          .catch(() => undefined);
        await broken
          .offerCashbackAllowedReads()
          .existsInvolveProgrammeForbidden(1)
          .catch(() => undefined);

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
        expect(capture.dump()).not.toContain(MEMBER_TEXT);
        expect(capture.dump()).toBe('');
      } finally {
        capture.restore();
      }
    });

    it('rejects NoSQL injection payloads before calling the Mongoose models', async () => {
      const offer = plainRows(null);
      const shop = plainRows(null);
      const adapter = adapterOf({
        offer: offer.model,
        involveShop: shop.model,
      });

      await expect(
        adapter.findLegacyMintOffer({ $gt: 0 } as never, 8001),
      ).rejects.toThrow(/not valid/);
      await expect(
        adapter.findXtraOffer({ $ne: null } as never),
      ).rejects.toThrow(/not valid/);
      await expect(
        adapter.findActiveXtraShop({
          offerId: '0fb100000000000000000001',
          shopId: { $gt: 0 } as never,
          now: new Date(),
        }),
      ).rejects.toThrow(/not valid/);
      await expect(
        adapter.findActiveXtraShop({
          offerId: '0fb100000000000000000001',
          shopId: 11,
          now: { $gt: '' } as never,
        }),
      ).rejects.toThrow(/not valid/);
      await expect(
        adapter.findManualOffer({ $gt: 0 } as never),
      ).rejects.toThrow(/not valid/);
      expect(offer.calls).toEqual([]);
      expect(shop.calls).toEqual([]);
    });
  });
});
