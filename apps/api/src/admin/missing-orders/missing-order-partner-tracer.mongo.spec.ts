import { Logger } from '@nestjs/common';
import mongoose, { type Connection, Types } from 'mongoose';

import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { selectedPlanUsesNamedIxscan } from 'src/involve/mongo-explain-index-proof';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  TRACKING_TAP_COLLECTION,
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TRACKING_TAP_RESULT_TIME_INDEX,
  TrackingTap,
  TrackingTapSchema,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { MissingOrderPartnerTracer } from './missing-order-partner-tracer.service';
import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';

/** Local only: CI sets no QA_LOCAL_MONGO_URI, so this suite is skipped there. */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * #3096 — the failed-tap read is hinted to the partial member index. A partial
 * index holds only the rows its filter matches, so the hint is complete only
 * because the query's `user_id` equality implies that filter; and the tracer
 * turns a failed read into "failed taps not known", never an error. This
 * proves against a real planner that the tracer's own query is accepted,
 * counts the member's same-shop failure and is planned on that index. The
 * read of when the tap log starts (its oldest row) is planned on the
 * `{ result, occurred_at }` index (#3109: the TTL keys on `expires_at`), and
 * a log that reaches back past the window gives an exact count.
 */
describeLocalMongo(
  'MissingOrderPartnerTracer failed taps (local Mongo)',
  () => {
    const databaseName = `gogocash_claim_failed_taps_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let makeTracer: () => MissingOrderPartnerTracer;
    const tapFinds: Record<string, unknown>[] = [];
    const isMemberRead = (command: Record<string, unknown>) =>
      Boolean((command.filter as { user_id?: unknown } | undefined)?.user_id);

    const member = new Types.ObjectId();
    const shopeeId = new Types.ObjectId();
    // Relative to now so the 90-day TTL monitor never removes a row mid-run.
    const purchaseDay = new Date(
      Math.floor((Date.now() - 2 * DAY_MS) / DAY_MS) * DAY_MS,
    );
    const failedAt = new Date(purchaseDay.getTime() - DAY_MS + 3_600_000);
    // Older than the 30-day window, inside the 90-day retention.
    const logStart = new Date(purchaseDay.getTime() - 60 * DAY_MS);

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, databaseName), {
          autoIndex: false,
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        if (event.command.find === TRACKING_TAP_COLLECTION) {
          tapFinds.push(event.command as Record<string, unknown>);
        }
      });

      const claimModel = connection.model(
        MissionOrder.name,
        MissionOrderSchema,
      );
      const offerModel = connection.model(Offer.name, OfferSchema);
      const deeplinkModel = connection.model(Deeplink.name, DeeplinkSchema);
      const activationModel = connection.model(
        GototrackActivationEvent.name,
        GototrackActivationEventSchema,
      );
      const trackingTapModel = connection.model(
        TrackingTap.name,
        TrackingTapSchema,
      );
      // The schema's own indexes, including the partial member index.
      await trackingTapModel.createIndexes();

      await connection.db!.collection('offers').insertMany([
        {
          _id: shopeeId,
          offer_id: 5031,
          source: 'involve',
          offer_name: 'Shopee TH - CPS',
          offer_name_display: 'Shopee',
        },
        {
          _id: new Types.ObjectId(),
          offer_id: 800,
          source: 'involve',
          offer_name: 'Lazada TH - CPS',
          offer_name_display: 'Lazada',
        },
      ]);
      const tap = (overrides: Record<string, unknown>) => ({
        occurred_at: failedAt,
        flow: 'involve_create_affiliate',
        partner: 'involve',
        user_id: member,
        offer_id: 5031,
        result: 'failure',
        failure_code: 'OFFER_NOT_AVAILABLE',
        ...overrides,
      });
      await connection.db!.collection(TRACKING_TAP_COLLECTION).insertMany([
        tap({}),
        // Another shop, a successful tap, and other members' failures: none
        // count, and the other members make the result/time index a real
        // alternative for the planner.
        tap({ offer_id: 800, failure_code: 'HTTP_502' }),
        tap({ result: 'success', failure_code: undefined }),
        // The log's oldest row: another member's tap, before the window.
        tap({
          user_id: new Types.ObjectId(),
          occurred_at: logStart,
          result: 'success',
          failure_code: undefined,
        }),
        ...Array.from({ length: 300 }, (_, index) =>
          tap({
            user_id: new Types.ObjectId(),
            occurred_at: new Date(failedAt.getTime() - index * 60_000),
          }),
        ),
      ]);

      // #6402 Part 34: the tracer reads through the port; the adapter is the
      // real one, so the same hinted commands still reach this real planner.
      makeTracer = () =>
        new MissingOrderPartnerTracer(
          new MongoMissingOrdersAdapter(
            claimModel,
            offerModel,
            undefined,
            undefined,
            undefined,
            deeplinkModel,
            activationModel,
            trackingTapModel,
          ),
        );
    });

    afterAll(async () => {
      if (!connection) return;
      await connection.dropDatabase();
      await connection.close();
    });

    it('given the hinted read > then Mongo accepts it, counts only the member’s same-shop failure and plans it on the member index', async () => {
      tapFinds.length = 0;

      const result = await makeTracer().traceClaim({
        user_id: member,
        offer_id: shopeeId,
        purchase_date: purchaseDay,
      });

      expect(result).toMatchObject({
        found: false,
        failedTapCount: 1,
        lastFailedTapAt: failedAt.toISOString(),
        failureCodes: ['OFFER_NOT_AVAILABLE'],
      });
      expect(result).not.toHaveProperty('failedTapCountCapped');

      const memberReads = tapFinds.filter(isMemberRead);
      expect(memberReads).toHaveLength(1);
      const command = memberReads[0];
      expect(command.hint).toBe(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX);
      // The equality that implies the index's `user_id: { $exists: true }`.
      expect(command.filter).toMatchObject({ user_id: member });
      const explain = await connection.db!.command({
        explain: {
          find: TRACKING_TAP_COLLECTION,
          filter: command.filter,
          projection: command.projection,
          sort: command.sort,
          limit: command.limit,
          hint: command.hint,
        },
        verbosity: 'executionStats',
      });
      expect(
        selectedPlanUsesNamedIxscan(
          explain,
          TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
        ),
      ).toBe(true);
    });

    it('given the member index is gone > then the failed-tap read fails inside the port, the tracer still answers with no failed-tap fields, and warns once', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        await connection
          .db!.collection(TRACKING_TAP_COLLECTION)
          .dropIndex(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX);
        const result = await makeTracer().traceClaim({
          user_id: member,
          offer_id: shopeeId,
          purchase_date: purchaseDay,
        });
        expect(result).toMatchObject({ found: false });
        expect(result).not.toHaveProperty('failedTapCount');
        expect(result).not.toHaveProperty('lastFailedTapAt');
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][0])).toMatch(
          /could not read failed taps 1 time\(s\)/,
        );
      } finally {
        warn.mockRestore();
        await connection.model(TrackingTap.name).createIndexes();
      }
    });

    it('given a fresh process > then it reads when the tap log starts once, on the result/time index', async () => {
      tapFinds.length = 0;
      const tracer = makeTracer();
      const claim = {
        user_id: member,
        offer_id: shopeeId,
        purchase_date: purchaseDay,
      };

      await tracer.traceClaim(claim);
      await tracer.traceClaim(claim);

      const startReads = tapFinds.filter((command) => !isMemberRead(command));
      expect(startReads).toHaveLength(1);
      const command = startReads[0];
      expect(command.hint).toBe(TRACKING_TAP_RESULT_TIME_INDEX);
      // The driver may send the sort as a Map.
      const sort =
        command.sort instanceof Map
          ? Object.fromEntries(command.sort)
          : command.sort;
      expect(sort).toEqual({ occurred_at: 1 });
      const explain = await connection.db!.command({
        explain: {
          find: TRACKING_TAP_COLLECTION,
          filter: command.filter,
          projection: command.projection,
          sort: command.sort,
          limit: command.limit,
          hint: command.hint,
        },
        verbosity: 'executionStats',
      });
      expect(
        selectedPlanUsesNamedIxscan(explain, TRACKING_TAP_RESULT_TIME_INDEX),
      ).toBe(true);
    });
  },
);
