import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';

import { captureEveryLog } from 'src/test-support/capture-every-log';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import { MongoInvolveReadAdapter } from './involve-read.mongo.adapter';
import type { MemberConversionRead } from './involve-read.port';

/**
 * #6465 Part 4: the commands `MongoInvolveReadAdapter` sends, pinned without a
 * database. CI runs this file. The contract (`involve-read.port.contract.*`)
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
}) =>
  new MongoInvolveReadAdapter(
    (models.offer ?? {}) as never,
    (models.conversion ?? {}) as never,
    (models.feeRate ?? {}) as never,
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
