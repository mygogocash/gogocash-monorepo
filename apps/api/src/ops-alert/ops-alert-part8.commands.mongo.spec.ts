import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import mongoose, { type Connection, Types } from 'mongoose';

import type { PosthogPersonDeletionSummary } from 'src/analytics/posthog-person-deletion.port';
import { MISSION_ORDER_COLLECTION } from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MongoDailyReportAdapter } from './daily-report.mongo.adapter';
import { OpsDailyReportService } from './ops-daily-report.service';

/**
 * The driver commands the daily report sends (#6401 Part 8). The recording was
 * taken on the code before the move, and the same steps run on the code behind
 * the port. Every command is kept whole, in the key order the driver sent it,
 * with its `maxTimeMS` if it had one: `$db`, `lsid`, `$clusterTime` and
 * `txnNumber` are the only fields dropped. The harness in
 * `recorded-service-call.ts` keeps neither the options nor the key order, so
 * it cannot show that a sort, a projection or a time limit survived the move.
 *
 * Each value is compared as the JSON text of the command, so a changed key
 * order fails too. Dates are written as `{ "$date": ... }`, an ObjectId as
 * `{ "$oid": ... }` (so an id sent as text is not read as an id sent as an
 * ObjectId) and a pattern as `{ "$regex": ..., "$flags": ... }` (JSON would
 * print it as `{}`). The report starts its reads together, so the commands of
 * one step are compared in sorted order: which of two independent reads the
 * server hears first is not a promise of the code. The report writes nothing,
 * so a write command of any kind on these collections fails the step.
 */
const EXPECTED = JSON.parse(
  readFileSync(path.join(__dirname, 'ops-alert-part8.commands.json'), 'utf8'),
) as Record<string, unknown[]>;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const TOUCHED = new Set(['offers', 'conversions', MISSION_ORDER_COLLECTION]);
const READ_COMMANDS = new Set(['find', 'aggregate']);
const WRITE_COMMANDS = new Set([
  'insert',
  'update',
  'delete',
  'findAndModify',
  'createIndexes',
  'create',
  'drop',
]);
const DROPPED_FIELDS = new Set(['$db', 'lsid', '$clusterTime', 'txnNumber']);

/** 06:00 on Tuesday 17 Nov 2026 in Bangkok. */
const NOW = new Date('2026-11-16T23:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const ago = (days: number): Date => new Date(NOW.getTime() - days * DAY_MS);

const oid = (n: number) =>
  new Types.ObjectId(`6551d0000000000000000${String(n).padStart(3, '0')}`);

/** A queue with nothing in it. */
const EMPTY_QUEUE: PosthogPersonDeletionSummary = {
  waiting: {
    count: 0,
    oldestRequestedAt: null,
    olderThan14Days: 0,
    withErrors: 0,
    asked: 0,
    notAsked: 0,
    withoutRequestedAt: 0,
  },
  closed: {
    proven: 0,
    noPersonFound: 0,
    personAbsentEventsUnverified: 0,
    unchecked: 0,
  },
  failed: 0,
  other: 0,
};

/** The command as it went out, minus the fields that change on every run. */
function commandText(command: Record<string, unknown>): string {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(command)) {
    if (DROPPED_FIELDS.has(key)) continue;
    kept[key] = value instanceof Map ? Object.fromEntries(value) : value;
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

describeLocalMongo(
  'the daily report sends the commands it sent before the move (#6401)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    const seen: Array<{ name: string; text: string }> = [];

    beforeAll(async () => {
      for (const level of ['log', 'warn', 'error', 'debug', 'verbose']) {
        jest
          .spyOn(Logger.prototype, level as 'log')
          .mockImplementation(() => undefined);
      }
      const database = `ops_alert_part8_commands_${process.pid}_${Date.now()}`;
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
          (READ_COMMANDS.has(event.commandName) ||
            WRITE_COMMANDS.has(event.commandName)) &&
          typeof collection === 'string' &&
          TOUCHED.has(collection)
        ) {
          seen.push({ name: event.commandName, text: commandText(command) });
        }
      });
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    /** The recorded commands of one step: sorted JSON text, and no write. */
    const take = (name: string): void => {
      const sent = seen.splice(0);
      expect(sent.filter((each) => WRITE_COMMANDS.has(each.name))).toEqual([]);
      const actual = sent.map((each) => each.text).sort();
      const expected = (EXPECTED[name] ?? []).map((c) => JSON.stringify(c));
      expect(actual).toEqual(expected.sort());
    };

    it("sends today's commands for the claims, the refresh links, the owed points and the postback orders", async () => {
      const offers = connection.model(Offer.name, OfferSchema);
      const missionOrders = connection.collection(MISSION_ORDER_COLLECTION);
      const conversions = connection.collection('conversions');
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const awaitingPullBetween = jest.fn();
      const service = new OpsDailyReportService(
        new MongoDailyReportAdapter(offers as never),
        { dispatch } as never,
        {
          failedTaps: async () => ({ available: false }),
          droppedTaps: async () => 0,
        },
        {
          totalsBetween: async () => ({
            partner: 'involve',
            total: 0,
            saved: 0,
            held: 0,
            dropped: 0,
            save_failed: 0,
          }),
          awaitingPullBetween,
        } as never,
        { summarize: async () => EMPTY_QUEUE } as never,
      );

      // ---- nothing stored, nothing waiting ----
      awaitingPullBetween.mockResolvedValue({ postbacks: 0, orders: [] });
      seen.length = 0;
      await expect(service.sendDailyReport(NOW)).resolves.toEqual({
        status: 'sent',
      });
      take('quiet');

      // ---- every read finds something ----
      await offers.collection.insertMany([
        {
          _id: oid(1),
          offer_id: 1001,
          offer_name: 'Lazada TH - CPS',
          source: 'involve',
          brand_id: oid(50),
          countries_iso: ['TH'],
          partner_availability: 'available',
          partner_last_sync_state: 'succeeded',
          partner_last_synced_at: ago(0),
          updatedAt: ago(0),
        },
        {
          _id: oid(2),
          offer_id: 1002,
          offer_name: 'Lazada Thailand',
          offer_name_display: 'Lazada Thailand Display',
          source: 'optimise',
          brand_id: oid(50),
          countries_iso: ['TH'],
          partner_availability: 'available',
          partner_last_sync_state: 'failed',
          partner_last_sync_error: 'provider_request_failed',
          updatedAt: ago(0),
        },
        {
          _id: oid(3),
          offer_id: 1003,
          offer_name: 'No brand shop',
          source: 'accesstrade',
        },
        {
          _id: oid(4),
          offer_id: 1004,
          offer_name: 'Switched off shop',
          source: 'involve',
          brand_id: oid(51),
          disabled: true,
        },
      ] as never);
      const claim = (n: number, over: Record<string, unknown>) => ({
        _id: oid(200 + n),
        offer_id: oid(1),
        status: 'pending',
        purchase_date: ago(60),
        partner_record_status: null,
        offer_snapshot: { name: 'Lazada TH - CPS', source: 'involve' },
        createdAt: ago(5),
        ...over,
      });
      await missionOrders.insertMany([
        claim(1, {}),
        claim(2, { offer_id: oid(2), createdAt: ago(9) }),
        // Five days from the partner's 90-day limit: near the deadline.
        claim(3, { purchase_date: ago(87) }),
        // Sent to the partner 40 days ago and never answered.
        claim(4, {
          status: 'under_review',
          partner_submitted_at: ago(40),
        }),
        // An order whose offer has been deleted.
        claim(5, { offer_id: oid(99), offer_snapshot: undefined }),
      ] as never);
      const sale = (n: number, over: Record<string, unknown>) => ({
        _id: oid(300 + n),
        conversion_id: 9000 + n,
        source: 'involve',
        offer_id: 1001,
        offer_name: 'Lazada TH - CPS',
        conversion_status: 'approved',
        payout: 12,
        user_id: oid(900),
        datetime_conversion: ago(20),
        lifecycle_occurred_at: ago(20),
        ...over,
      });
      await conversions.insertMany([
        // Owed, approved 20 days ago: overdue, inside the 90-day reach.
        sale(1, {}),
        // Owed and approved 120 days ago: overdue and too old.
        sale(2, {
          lifecycle_occurred_at: ago(120),
          datetime_conversion: ago(125),
        }),
        // Paid already.
        sale(3, { add_point: true }),
        // The orders the waiting postbacks name.
        sale(4, { partner_paid_at: ago(3) }),
        sale(5, { source: 'accesstrade' }),
      ] as never);
      awaitingPullBetween.mockResolvedValue({
        postbacks: 4,
        orders: [
          { conversion_id: '9004', latest_at: ago(1) },
          { conversion_id: '9005', latest_at: ago(1) },
          { conversion_id: '9001', latest_at: ago(2) },
        ],
      });
      seen.length = 0;
      await expect(service.sendDailyReport(NOW)).resolves.toEqual({
        status: 'sent',
      });
      take('busy');

      // ---- the postbacks name no order the report can look up ----
      awaitingPullBetween.mockResolvedValue({
        postbacks: 4,
        orders: [
          { conversion_id: 'abc', latest_at: ago(1) },
          { conversion_id: '0', latest_at: ago(1) },
          { conversion_id: '-5', latest_at: ago(1) },
          { conversion_id: '1.5', latest_at: ago(1) },
        ],
      });
      seen.length = 0;
      await expect(service.sendDailyReport(NOW)).resolves.toEqual({
        status: 'sent',
      });
      take('noOrderToLookUp');
    });

    it('matched the captured commands', () => {
      expect(Object.keys(EXPECTED).sort()).toEqual([
        'busy',
        'noOrderToLookUp',
        'quiet',
      ]);
    });
  },
);
