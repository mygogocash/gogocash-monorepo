import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, Types } from 'mongoose';

import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import { AFFILIATE_MINT_RESERVATION_COLLECTION } from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import { MongoAlertSweepsAdapter } from './alert-sweeps.mongo.adapter';
import { OfferPendingReviewAlertService } from './offer-pending-review-alert.service';
import { StuckMintReservationAlertService } from './stuck-mint-reservation-alert.service';
import { UntaggedOrdersWeeklyService } from './untagged-orders-weekly.service';

/**
 * The driver commands the pending-offer sweep, the stuck-reservation sweep and
 * the untagged-order report send (#6401 Part 7). The recording was taken on the
 * code before the move, and the same steps run on the code behind the port.
 * Every command is kept whole, in the key order the driver sent it, with its
 * `maxTimeMS` and `hint` if it had any: `$db`, `lsid`, `$clusterTime` and
 * `txnNumber` are the only fields dropped. The harness in
 * `recorded-service-call.ts` keeps neither the options nor the key order, so
 * it cannot show that a sort, a limit or a stamp's filter survived the move.
 *
 * Each value is compared as the JSON text of the command, so a changed key
 * order fails too. Dates are written as `{ "$date": ... }`, an ObjectId as
 * `{ "$oid": ... }` (so an id sent as text is not read as an id sent as an
 * ObjectId) and a pattern as `{ "$regex": ..., "$flags": ... }` (JSON would
 * print it as `{}`). A find sort comes out of its Map first, or it would be pinned as
 * `{}`. The clock is frozen, so the stamps are the same on every run. The
 * offer ids a name or brand read asks for follow the order MongoDB returned its
 * groups in, which it does not promise, so that one list is sorted before it
 * is compared.
 */
const EXPECTED = JSON.parse(
  readFileSync(path.join(__dirname, 'ops-alert-part7.commands.json'), 'utf8'),
) as Record<string, unknown[]>;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const TOUCHED = new Set([
  'offers',
  'conversions',
  AFFILIATE_MINT_RESERVATION_COLLECTION,
]);
const SEEN_COMMANDS = new Set(['find', 'aggregate', 'update']);
const DROPPED_FIELDS = new Set(['$db', 'lsid', '$clusterTime', 'txnNumber']);

/** Sunday 15 Nov 2026, 12:00 in Bangkok, inside ISO week 2026-W46. */
const NOW = new Date('2026-11-15T05:00:00.000Z');

const oid = (n: number) =>
  new Types.ObjectId(`6551d0000000000000000${String(n).padStart(3, '0')}`);

/** The name or brand read's filter with its offer ids in ascending order. */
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
    // A pattern is `{}` in JSON, so a changed pattern would go unseen.
    if (raw instanceof RegExp) return { $regex: raw.source, $flags: raw.flags };
    if ((raw as { _bsontype?: string } | null)?._bsontype === 'ObjectId') {
      return { $oid: String(raw) };
    }
    return value;
  });
}

/** Only `Date` is faked: the driver's timers run as usual. */
function freezeDate(now: Date): void {
  jest.useFakeTimers({
    now,
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

describeLocalMongo(
  'the alert sweeps send the commands they sent before the move (#6401)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    const seen: string[] = [];
    const saved: Record<string, string | undefined> = {};
    const ENV = {
      UNTAGGED_ORDER_ALERT_ENABLED: '1',
      UNTAGGED_ORDER_WEEKLY_THRESHOLD: '3',
    } as const;

    beforeAll(async () => {
      for (const [key, value] of Object.entries(ENV)) {
        saved[key] = process.env[key];
        process.env[key] = value;
      }
      for (const level of ['log', 'warn', 'error', 'debug', 'verbose']) {
        jest
          .spyOn(Logger.prototype, level as 'log')
          .mockImplementation(() => undefined);
      }
      const database = `ops_alert_part7_commands_${process.pid}_${Date.now()}`;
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
          SEEN_COMMANDS.has(event.commandName) &&
          typeof collection === 'string' &&
          TOUCHED.has(collection)
        ) {
          seen.push(commandText(command));
        }
      });
      freezeDate(NOW);
    });

    afterAll(async () => {
      jest.useRealTimers();
      jest.restoreAllMocks();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** The recorded commands of one step, compared as JSON text in sent order. */
    const take = (name: string): void => {
      const actual = seen.splice(0);
      const expected = (EXPECTED[name] ?? []).map((c) => JSON.stringify(c));
      expect(actual).toEqual(expected);
    };

    it("sends today's commands for the pending offers, the stuck reservations and the untagged report", async () => {
      const offers = connection.model(Offer.name, OfferSchema);
      const deeplinks = connection.model(Deeplink.name, DeeplinkSchema);
      const conversions = connection.model(Conversion.name, ConversionSchema);
      const reservations = connection.collection(
        AFFILIATE_MINT_RESERVATION_COLLECTION,
      );
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });

      const sweeps = new MongoAlertSweepsAdapter(
        offers as never,
        deeplinks as never,
        conversions as never,
      );
      const pending = new OfferPendingReviewAlertService(sweeps, {
        dispatch,
      } as never);
      const stuck = new StuckMintReservationAlertService(sweeps, {
        dispatch,
      } as never);
      const untagged = new UntaggedOrdersWeeklyService(sweeps, {
        dispatch,
      } as never);

      seen.length = 0;

      // ---- the pending offers ----
      const offer = (n: number, over: Record<string, unknown>) => ({
        _id: oid(n),
        offer_id: 1000 + n,
        merchant_id: 500 + n,
        offer_name: `Shop ${n}`,
        offer_name_display: `Shop ${n} Display`,
        source: 'involve',
        status: 'pending_review',
        createdAt: new Date(`2026-11-1${n}T05:00:00.000Z`),
        updatedAt: new Date('2026-11-14T05:00:00.000Z'),
        ...over,
      });
      dispatch.mockResolvedValue({ status: 'sent' });
      await expect(pending.sweepAndAlert()).resolves.toEqual({
        alerted: 0,
        status: 'noop',
      });
      take('pendingQuiet');

      await offers.collection.insertMany([
        offer(1, { createdAt: new Date('2026-11-10T05:00:00.000Z') }),
        offer(2, { createdAt: new Date('2026-11-13T05:00:00.000Z') }),
        offer(3, { ops_alerted_at: new Date('2026-11-12T05:00:00.000Z') }),
        offer(4, { status: 'approved' }),
        offer(5, { offer_name_display: undefined }),
      ] as never);
      await expect(pending.sweepAndAlert()).resolves.toEqual({
        alerted: 3,
        status: 'sent',
      });
      take('pendingSent');

      await offers.collection.insertOne(
        offer(6, {
          createdAt: new Date('2026-11-14T05:00:00.000Z'),
        }) as never,
      );
      dispatch.mockResolvedValueOnce({ status: 'failed' });
      await expect(pending.sweepAndAlert()).resolves.toEqual({
        alerted: 0,
        status: 'failed',
      });
      take('pendingFailed');

      dispatch.mockResolvedValueOnce({ status: 'skipped_duplicate' });
      await expect(pending.sweepAndAlert()).resolves.toEqual({
        alerted: 1,
        status: 'skipped',
      });
      take('pendingDuplicate');

      // ---- the stuck mint reservations ----
      const reservation = (id: string, over: Record<string, unknown>) => ({
        _id: id,
        source: 'involve',
        user_id: oid(900),
        offer_id: 1001,
        merchant_id: 501,
        status: 'provider_started',
        lease_expires_at: new Date('2026-11-15T03:00:00.000Z'),
        created_at: new Date('2026-11-15T02:00:00.000Z'),
        updated_at: new Date('2026-11-15T02:00:00.000Z'),
        ...over,
      });
      await expect(stuck.sweepAndAlert()).resolves.toEqual({
        alerted: 0,
        status: 'noop',
      });
      take('stuckQuiet');

      await reservations.insertMany([
        reservation('res-a', {
          lease_expires_at: new Date('2026-11-15T03:30:00.000Z'),
        }),
        reservation('res-b', {
          offer_id: 1002,
          lease_expires_at: new Date('2026-11-15T02:30:00.000Z'),
        }),
        reservation('res-c', {
          user_id: oid(901),
          lease_expires_at: new Date('2026-11-15T03:45:00.000Z'),
        }),
        reservation('res-d', {
          lease_expires_at: new Date('2026-11-15T04:50:00.000Z'),
        }),
        reservation('res-e', { status: 'committed' }),
        reservation('res-f', {
          ops_alerted_at: new Date('2026-11-15T04:00:00.000Z'),
        }),
      ] as never);
      await expect(stuck.sweepAndAlert()).resolves.toEqual({
        alerted: 3,
        status: 'sent',
      });
      take('stuckSent');

      await reservations.insertOne(
        reservation('res-g', {
          lease_expires_at: new Date('2026-11-15T01:00:00.000Z'),
        }) as never,
      );
      dispatch.mockResolvedValueOnce({ status: 'failed' });
      await expect(stuck.sweepAndAlert()).resolves.toEqual({
        alerted: 0,
        status: 'failed',
      });
      take('stuckFailed');

      // ---- the untagged-order report ----
      const conv = (n: number, over: Record<string, unknown>) => ({
        _id: oid(300 + n),
        conversion_id: 7000 + n,
        source: 'involve',
        offer_id: 5030,
        offer_name: 'Lazada Talent',
        aff_sub1: 'guest',
        datetime_conversion: new Date('2026-11-12T05:00:00.000Z'),
        ...over,
      });
      await expect(untagged.weeklyReport(NOW, 12)).resolves.toEqual(
        expect.objectContaining({ rows: [] }),
      );
      take('untaggedReportEmpty');

      await offers.collection.insertMany([
        {
          _id: oid(80),
          offer_id: 5030,
          source: 'involve',
          brand_id: oid(50),
          offer_name: 'Lazada Talent',
        },
        { _id: oid(81), offer_id: 7, source: 'involve' },
      ] as never);
      await conversions.collection.insertMany([
        conv(1, {}),
        conv(2, { datetime_conversion: new Date('2026-11-09T17:30:00.000Z') }),
        conv(3, { aff_sub1: '', offer_name: 'Lazada Talent Store' }),
        conv(4, {
          user_id: oid(900),
          attribution_source: 'member_claim',
        }),
        conv(5, { datetime_conversion: new Date('2026-11-05T05:00:00.000Z') }),
        conv(6, { offer_id: 7, offer_name: 'Shopee TH' }),
        conv(7, { offer_id: 7, offer_name: 'Shopee TH' }),
        conv(8, { source: 'optimise', offer_name: 'Lazada Optimise' }),
        conv(9, {
          user_id: oid(901),
          aff_sub1: `user_id:${oid(901).toHexString()}`,
        }),
        conv(10, { user_id: oid(902), aff_sub1: 'guest' }),
        // Before the oldest listed week (the page reads 12 weeks back).
        conv(11, { datetime_conversion: new Date('2026-08-10T05:00:00.000Z') }),
      ] as never);
      const report = await untagged.weeklyReport(NOW, 12);
      expect(report.rows.map((row) => [row.offer_id, row.count])).toEqual([
        [5030, 4],
        [7, 2],
        [5030, 1],
        [5030, 1],
      ]);
      take('untaggedReport');

      await expect(untagged.sweepAndAlert(NOW)).resolves.toEqual({
        shops: 1,
        status: 'sent',
      });
      take('untaggedAlertSent');

      process.env.UNTAGGED_ORDER_ALERT_ENABLED = '0';
      try {
        await expect(untagged.sweepAndAlert(NOW)).resolves.toEqual({
          shops: 0,
          status: 'disabled',
        });
      } finally {
        process.env.UNTAGGED_ORDER_ALERT_ENABLED = '1';
      }
      take('untaggedAlertDisabled');
    });

    it('matched the captured commands', () => {
      expect(Object.keys(EXPECTED).sort()).toEqual([
        'pendingDuplicate',
        'pendingFailed',
        'pendingQuiet',
        'pendingSent',
        'stuckFailed',
        'stuckQuiet',
        'stuckSent',
        'untaggedAlertDisabled',
        'untaggedAlertSent',
        'untaggedReport',
        'untaggedReportEmpty',
      ]);
    });
  },
);
