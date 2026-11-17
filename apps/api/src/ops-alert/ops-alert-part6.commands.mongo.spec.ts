import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, Types } from 'mongoose';

import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_RESULT_TIME_INDEX,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import { TRACKING_TAP_DROP_COUNTS_COLLECTION } from 'src/tracking-tap/tracking-tap-drop-count';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { TrackingTapsFailedTapsReader } from './failed-taps.reader';
import { shopOrdersWatchWindows } from './shop-orders-watch';
import { ShopOrdersWatchService } from './shop-orders-watch.service';
import { MongoTapReportsAdapter } from './tap-reports.mongo.adapter';
import { TapsVsConversionsWeeklyService } from './taps-vs-conversions-weekly.service';

/**
 * The driver commands the three tracking-tap reports send (#6401 Part 6).
 * The recording was taken on the code before the move, and the same steps run
 * on the code behind the port. Every command is kept whole, in the key order
 * the driver sent it, with its `hint` and `maxTimeMS`: `$db`, `lsid`,
 * `$clusterTime` and `txnNumber` are the only fields dropped. The harness in
 * `recorded-service-call.ts` keeps neither the options nor the key order, so
 * it cannot show that a time limit or a hint survived the move.
 *
 * Each value is compared as the JSON text of the command, so a changed key
 * order fails too. Dates are written as `{ "$date": ... }`. A find sort comes
 * out of its Map first, or it would be pinned as `{}`. The weekly report sends
 * its tap read and its conversion read together, so that step's commands are
 * sorted by their text: the server may start either first. The offer ids a
 * name read asks for follow the order MongoDB returned its groups in, which it
 * does not promise (the order changes between server processes, on the code
 * before the move too), so that one list is sorted before it is compared.
 */
const EXPECTED = JSON.parse(
  readFileSync(path.join(__dirname, 'ops-alert-part6.commands.json'), 'utf8'),
) as Record<string, unknown[]>;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const TOUCHED = new Set([
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_DROP_COUNTS_COLLECTION,
  'offers',
  'conversions',
]);
const DROPPED_FIELDS = new Set(['$db', 'lsid', '$clusterTime', 'txnNumber']);

/** The daily report's day: Sunday 15 Nov 2026 in Bangkok. */
const DAY = {
  from: new Date('2026-11-14T17:00:00.000Z'),
  to: new Date('2026-11-15T17:00:00.000Z'),
};
/** Monday 16 Nov 2026, 06:45 Bangkok: week 2026-W46 has just ended. */
const WEEKLY_NOW = new Date('2026-11-15T23:45:00.000Z');
/** Tuesday 17 Nov 2026, 07:30 Bangkok. */
const WATCH_NOW = new Date('2026-11-17T00:30:00.000Z');

const oid = (n: number) =>
  new Types.ObjectId(`6551c0000000000000000${String(n).padStart(3, '0')}`);

/** The name read's filter with its offer ids in ascending order. */
function withSortedOfferIds(filter: unknown): unknown {
  const ids = (filter as { offer_id?: { $in?: unknown } } | null)?.offer_id
    ?.$in;
  if (!Array.isArray(ids)) return filter;
  return {
    ...(filter as object),
    offer_id: {
      ...(filter as { offer_id: object }).offer_id,
      $in: [...(ids as number[])].sort((a, b) => a - b),
    },
  };
}

/** The command as it went out, minus the fields that change on every run. */
function commandText(command: Record<string, unknown>): string {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(command)) {
    if (DROPPED_FIELDS.has(key)) continue;
    if (key === 'filter') kept[key] = withSortedOfferIds(value);
    else kept[key] = value instanceof Map ? Object.fromEntries(value) : value;
  }
  return JSON.stringify(kept, function (this: unknown, key, value: unknown) {
    const raw = (this as Record<string, unknown>)[key];
    if (raw instanceof Date) return { $date: raw.toISOString() };
    if (raw instanceof Map) return Object.fromEntries(raw);
    return value;
  });
}

describeLocalMongo(
  'the tracking-tap reports send the commands they sent before the move (#6401)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    const seen: string[] = [];
    const OLD_SWITCH = process.env.SHOP_ORDERS_WATCH_ENABLED;

    beforeAll(async () => {
      process.env.SHOP_ORDERS_WATCH_ENABLED = '1';
      for (const level of ['log', 'warn', 'error', 'debug', 'verbose']) {
        jest
          .spyOn(Logger.prototype, level as 'log')
          .mockImplementation(() => undefined);
      }
      const database = `ops_alert_part6_commands_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        const command = event.command as Record<string, unknown>;
        const collection = command[event.commandName];
        if (
          (event.commandName === 'find' || event.commandName === 'aggregate') &&
          typeof collection === 'string' &&
          TOUCHED.has(collection)
        ) {
          seen.push(commandText(command));
        }
      });
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      if (OLD_SWITCH === undefined)
        delete process.env.SHOP_ORDERS_WATCH_ENABLED;
      else process.env.SHOP_ORDERS_WATCH_ENABLED = OLD_SWITCH;
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** The recorded commands of one step, compared as JSON text in sent order. */
    const take = (name: string, sorted = false): void => {
      const actual = seen.splice(0);
      const expected = (EXPECTED[name] ?? []).map((c) => JSON.stringify(c));
      if (sorted) {
        actual.sort();
        expected.sort();
      }
      expect(actual).toEqual(expected);
    };

    it("sends today's commands for the failed taps, the weekly report and the watch", async () => {
      const offers = connection.model(Offer.name, OfferSchema);
      const conversions = connection.model(Conversion.name, ConversionSchema);
      const taps = connection.collection(TRACKING_TAP_COLLECTION);
      await taps.createIndex(
        { result: 1, occurred_at: 1 },
        { name: TRACKING_TAP_RESULT_TIME_INDEX },
      );
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const runs = { recordRun: jest.fn().mockResolvedValue(undefined) };

      const adapter = new MongoTapReportsAdapter(
        offers as never,
        conversions as never,
      );
      const reader = new TrackingTapsFailedTapsReader(adapter);
      const weekly = new TapsVsConversionsWeeklyService(adapter, {
        dispatch,
      } as never);
      const watch = new ShopOrdersWatchService(
        adapter,
        { dispatch } as never,
        runs as never,
      );

      const tap = (n: number, over: Record<string, unknown>) => ({
        _id: oid(n),
        user_id: oid(900 + n),
        result: 'failure',
        partner: 'involve',
        offer_id: 101,
        countries: ['TH'],
        occurred_at: new Date('2026-11-15T03:00:00.000Z'),
        ...over,
      });

      seen.length = 0;

      // ---- the daily report's failed taps and drop count ----
      await expect(reader.failedTaps(DAY)).resolves.toEqual({
        available: false,
      });
      take('readerNotRecorded');

      await taps.insertMany([
        tap(1, { failure_code: 'OFFER_NOT_AVAILABLE' }),
        tap(2, { failure_code: 'OFFER_NOT_AVAILABLE' }),
        tap(3, { failure_code: 'OFFER_NOT_AVAILABLE' }),
        tap(4, { failure_code: 'SPONSOR_MINT_FAILED' }),
        tap(5, { partner: 'optimise', offer_id: 202, countries: ['TH', 'MY'] }),
        tap(6, { partner: 'optimise', offer_id: 202, countries: ['TH', 'MY'] }),
        tap(7, {
          offer_id: undefined,
          shop_id: 'xs-9',
          countries: undefined,
        }),
        tap(8, { result: 'success' }),
        tap(9, { occurred_at: new Date('2026-11-13T03:00:00.000Z') }),
      ]);
      await offers.collection.insertMany([
        {
          _id: oid(101),
          offer_id: 101,
          source: 'involve',
          offer_name: 'Shopee TH - CPS',
          offer_name_display: 'Shopee',
          cashback: '5%',
        },
        {
          _id: oid(102),
          offer_id: 202,
          source: 'optimise',
          offer_name_display: 'Lazada Thailand',
        },
        {
          _id: oid(103),
          offer_id: 303,
          source: 'involve',
          offer_name: 'Not asked for',
        },
      ] as never);

      await expect(reader.failedTaps(DAY)).resolves.toEqual({
        available: true,
        total: 7,
        groups: [
          {
            shop: 'Shopee',
            source: 'involve',
            country: 'TH',
            failed: 4,
            topReason: 'Offer not available',
          },
          {
            shop: 'Lazada Thailand',
            source: 'optimise',
            country: 'TH, MY',
            failed: 2,
            topReason: undefined,
          },
          {
            shop: 'Xtra shop xs-9',
            source: 'involve',
            country: '',
            failed: 1,
            topReason: undefined,
          },
        ],
      });
      take('readerGroups');

      await connection
        .collection(TRACKING_TAP_DROP_COUNTS_COLLECTION)
        .insertOne({
          _id: '2026-11-15',
          count: 12,
          updated_at: new Date('2026-11-15T10:00:00.000Z'),
        } as never);
      await expect(reader.droppedTaps(DAY.from)).resolves.toBe(12);
      await expect(
        reader.droppedTaps(new Date('2026-11-12T17:00:00.000Z')),
      ).resolves.toBe(0);
      take('readerDropped');

      // ---- the weekly report ----
      const noCover = await weekly.reportForLastCompletedWeek(WEEKLY_NOW);
      expect(noCover).toEqual(
        expect.objectContaining({
          week: '2026-W46',
          taps_available: false,
          total_taps: 0,
          total_conversions: 0,
        }),
      );
      take('weeklyNoCover', true);

      const inWeek = (n: number, over: Record<string, unknown>) =>
        tap(n, {
          result: 'success',
          occurred_at: new Date('2026-11-12T03:00:00.000Z'),
          ...over,
        });
      await taps.insertMany([
        inWeek(20, { occurred_at: new Date('2026-11-02T03:00:00.000Z') }),
        inWeek(21, {}),
        inWeek(22, {}),
        inWeek(23, {}),
        inWeek(24, { partner: 'optimise', offer_id: 202 }),
        inWeek(25, { offer_id: '101' }),
        inWeek(26, { occurred_at: new Date('2026-11-15T17:00:00.000Z') }),
      ]);
      const conv = (n: number, over: Record<string, unknown>) => ({
        _id: oid(300 + n),
        user_id: oid(900 + n),
        aff_sub1: `user_id:${oid(900 + n).toHexString()}`,
        source: 'involve',
        offer_id: 101,
        offer_name: 'Shopee TH - CPS',
        datetime_conversion: new Date('2026-11-12T05:00:00.000Z'),
        ...over,
      });
      await conversions.collection.insertMany([
        conv(1, {}),
        conv(2, {}),
        conv(3, {
          offer_id: 5,
          catalog_offer_source: 'manual',
          catalog_offer_id: 77,
          offer_name: 'Manual shop',
        }),
        conv(4, { quest_synthetic_reward: true }),
        conv(5, { offer_name: 'referral_bonus_conversion' }),
        conv(6, { datetime_conversion: new Date('2026-11-20T05:00:00.000Z') }),
        conv(7, { offer_id: 'not-a-number' }),
      ] as never);
      const report = await weekly.reportForLastCompletedWeek(WEEKLY_NOW);
      expect(report).toEqual({
        week: '2026-W46',
        starts_on: '2026-11-09',
        ends_on: '2026-11-15',
        taps_available: true,
        total_taps: 5,
        total_conversions: 3,
        shops: 3,
        trimmed: 0,
        rows: [
          {
            network: 'Involve Asia',
            source: 'involve',
            offer_id: 101,
            shop: 'Shopee',
            taps: 4,
            conversions: 2,
            conversions_per_tap: '50%',
          },
          {
            network: 'Optimise',
            source: 'optimise',
            offer_id: 202,
            shop: 'Lazada Thailand',
            taps: 1,
            conversions: 0,
            conversions_per_tap: '0%',
          },
          {
            network: 'Manual link',
            source: 'manual',
            offer_id: 77,
            shop: 'Manual shop',
            taps: 0,
            conversions: 1,
            conversions_per_tap: 'No taps',
          },
        ],
      });
      take('weeklyFull', true);

      // ---- the shop-orders watch ----
      const windows = shopOrdersWatchWindows(WATCH_NOW);
      await expect(watch.run(WATCH_NOW)).resolves.toEqual({
        status: 'not_enough_history',
        judged: 0,
        flagged: 0,
      });
      take('watchNotEnoughHistory');

      const older = new Date(windows.baselineStart.getTime() - 3_600_000);
      const baselineAt = new Date(windows.baselineStart.getTime() + 3_600_000);
      const recentAt = new Date(windows.recentStart.getTime() + 3_600_000);
      await taps.insertMany([
        inWeek(40, { occurred_at: older }),
        ...[41, 42, 43].map((n) => inWeek(n, { occurred_at: baselineAt })),
        ...[44, 45].map((n) => inWeek(n, { occurred_at: recentAt })),
        inWeek(46, { offer_id: '101', occurred_at: recentAt }),
        inWeek(47, { result: 'failure', occurred_at: recentAt }),
        inWeek(48, {
          offer_id: 202,
          partner: 'optimise',
          occurred_at: recentAt,
        }),
      ]);
      await conversions.collection.insertMany([
        conv(20, { datetime_conversion: baselineAt }),
        conv(21, { datetime_conversion: recentAt }),
        conv(22, {
          datetime_conversion: recentAt,
          quest_synthetic_reward: true,
        }),
      ] as never);
      const ran = await watch.run(WATCH_NOW);
      expect(ran.status).toBe('nothing_judged');
      expect(ran).toEqual({ status: 'nothing_judged', judged: 0, flagged: 0 });
      take('watchRun');

      await taps.dropIndex(TRACKING_TAP_RESULT_TIME_INDEX);
      try {
        await expect(watch.run(WATCH_NOW)).resolves.toEqual({
          status: 'taps_unreadable',
          judged: 0,
          flagged: 0,
        });
      } finally {
        await taps.createIndex(
          { result: 1, occurred_at: 1 },
          { name: TRACKING_TAP_RESULT_TIME_INDEX },
        );
      }
      take('watchIndexMissing');
      expect(runs.recordRun).toHaveBeenCalledTimes(3);
    });

    it('matched the captured commands', () => {
      expect(Object.keys(EXPECTED).sort()).toEqual([
        'readerDropped',
        'readerGroups',
        'readerNotRecorded',
        'watchIndexMissing',
        'watchNotEnoughHistory',
        'watchRun',
        'weeklyFull',
        'weeklyNoCover',
      ]);
    });
  },
);
