import { Logger } from '@nestjs/common';
import mongoose, { type Connection, type Model } from 'mongoose';

import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from 'src/ops-alert/schemas/ops-alert-delivery.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import {
  PartnerRereadHealthRecord,
  PartnerRereadHealthSchema,
} from 'src/withdraw/schemas/partner-reread-health.schema';

import type { PartnerRereadPartner } from './partner-reread-health';
import { PartnerRereadHealthService } from './partner-reread-health.service';
import { MongoPartnerRereadHealthAdapter } from './partner-reread-health.mongo.adapter';

/**
 * #6358 review of #6550, on a REAL replica set with the real ops alert
 * service and its delivery ledger: the stuck-orders email is one occurrence
 * per partner per Bangkok day, and the ledger keeps the first send of an
 * occurrence and answers every later one `skipped_duplicate`. The 12-hour
 * pull and the nightly re-read share the partner's record, so each email
 * names every stored order at or past the threshold that failed within the
 * forget window, not only the orders of the run that sends it. Whichever job
 * sends first names them all. Each partner keeps its own occurrence.
 *
 * Times are UTC; Bangkok is UTC+7. The nightly re-read runs at 03:30 in
 * Bangkok (20:30Z the day before); the 12-hour pull's times depend on the
 * server's clock, so both orders are tried.
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set URI. Run it
 * with `npm run test:mongo -w gogocash-api --
 * src/withdraw/cronjob/partner-reread-health.stuck-orders.mongo.spec.ts`.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** Untyped on purpose: tsc stays fast and the cases assert plain values. */
type AnyModel = Model<any>;
type Asked = { occurrenceId: string; status: string; stuckOrders: string };

describeLocalMongo(
  'the stuck-orders email names every stuck order (real replica set, #6358 review)',
  () => {
    jest.setTimeout(60_000);
    const database = `stuck_orders_email_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let deliveries: AnyModel;
    let healthModel: AnyModel;
    const sentTexts: string[] = [];

    /** The partner health over the real ops alert service, with mail recorded. */
    function build() {
      const ops = new OpsAlertService(
        deliveries as never,
        {
          sendEmail: jest.fn(async (input: { text: string }) => {
            sentTexts.push(input.text);
            return { providerMessageId: `message-${sentTexts.length}` };
          }),
        } as never,
        { renderOpsAlert: jest.fn(async () => '<p></p>') } as never,
        {
          recipientsFor: jest.fn(async (_event: string, fallback: string) => [
            fallback,
          ]),
        } as never,
        { get: () => 'ops@example.test' } as never,
      );
      const asked: Asked[] = [];
      const dispatch = ops.dispatch.bind(ops);
      jest.spyOn(ops, 'dispatch').mockImplementation(async (input) => {
        const result = await dispatch(input);
        asked.push({
          occurrenceId: input.occurrenceId,
          status: result.status,
          stuckOrders: String(
            (input.vars as Record<string, string> | undefined)?.stuckOrders ??
              '',
          ),
        });
        return result;
      });
      return {
        health: new PartnerRereadHealthService(
          new MongoPartnerRereadHealthAdapter(healthModel as never),
          ops,
        ),
        asked,
      };
    }

    /** One run of a partner's pull or re-read in which `ids` failed to save. */
    const failed = (ids: string[]) => ({
      kind: 'ok' as const,
      ingested: 10 + ids.length,
      failedOrders: ids,
    });
    const at = (iso: string) => new Date(iso);
    /** The stuck-orders occurrences that were sent, with the ids they named. */
    const sent = (asked: Asked[]) =>
      asked
        .filter((ask) => ask.status === 'sent')
        .map((ask) => [ask.occurrenceId, ask.stuckOrders]);
    const run = (
      health: PartnerRereadHealthService,
      partner: PartnerRereadPartner,
      ids: string[],
      iso: string,
    ) => health.recordRun(partner, failed(ids), at(iso));

    beforeAll(async () => {
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
        })
        .asPromise();
      const hello = await connection.db!.admin().command({ hello: 1 });
      if (connection.db!.databaseName !== database || !hello.setName) {
        throw new Error(
          'This suite needs a loopback replica set and its own database.',
        );
      }
      deliveries = connection.model(
        OpsAlertDelivery.name,
        OpsAlertDeliverySchema,
      ) as AnyModel;
      healthModel = connection.model(
        PartnerRereadHealthRecord.name,
        PartnerRereadHealthSchema,
      ) as unknown as AnyModel;
      for (const model of Object.values(connection.models)) {
        await connection.createCollection(model.collection.collectionName);
      }
      await Promise.all(
        Object.values(connection.models).map((model) => model.init()),
      );
      // The unique occurrence index the first-wins ledger relies on.
      await deliveries.createIndexes();
    });

    afterAll(async () => {
      if (connection) {
        await connection.dropDatabase();
        await connection.close();
      }
    });

    beforeEach(async () => {
      await deliveries.deleteMany({});
      await healthModel.deleteMany({});
      sentTexts.length = 0;
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => jest.restoreAllMocks());

    it('(a) the pull sends first, then the re-read, on the same Bangkok day: the first email names both jobs’ stuck orders', async () => {
      const { health, asked } = build();
      // B: an older order only the nightly re-read reads. A: a recent order
      // the 12-hour pull reads. The server runs on Bangkok time, so the pull
      // at 00:00 is the first job of the Bangkok day.
      await run(health, 'involve', ['B'], '2026-11-13T20:30:00Z'); // re-read, 14 Nov 03:30
      await run(health, 'involve', ['B'], '2026-11-14T20:30:00Z'); // re-read, 15 Nov 03:30
      await run(health, 'involve', ['A'], '2026-11-15T05:00:00Z'); // pull, 15 Nov 12:00
      await run(health, 'involve', ['A'], '2026-11-15T17:00:00Z'); // pull, 16 Nov 00:00
      await run(health, 'involve', ['B'], '2026-11-15T20:30:00Z'); // re-read, 16 Nov 03:30

      expect(sent(asked)).toEqual([
        ['partner-reread-stuck-orders:involve:2026-11-15', 'B'],
        ['partner-reread-stuck-orders:involve:2026-11-16', 'A, B'],
      ]);
      // The re-read's own ask that day came second and was not sent.
      expect(asked[asked.length - 1]).toEqual({
        occurrenceId: 'partner-reread-stuck-orders:involve:2026-11-16',
        status: 'skipped_duplicate',
        stuckOrders: 'B, A',
      });
      // What went out: both ids, as bullets, and nothing else of the order.
      expect(sentTexts[sentTexts.length - 1]).toContain('• A\n• B');
    });

    it('(b) the re-read sends first, then the pull, on the same Bangkok day: the first email names both jobs’ stuck orders', async () => {
      const { health, asked } = build();
      // The server runs on UTC: the re-read at 03:30 in Bangkok is the first
      // job of the Bangkok day, and the pulls run at 07:00 and 19:00.
      await run(health, 'involve', ['B'], '2026-11-14T20:30:00Z'); // re-read, 15 Nov 03:30
      await run(health, 'involve', ['A'], '2026-11-15T00:00:00Z'); // pull, 15 Nov 07:00
      await run(health, 'involve', ['A'], '2026-11-15T12:00:00Z'); // pull, 15 Nov 19:00
      await run(health, 'involve', ['B'], '2026-11-15T20:30:00Z'); // re-read, 16 Nov 03:30
      await run(health, 'involve', ['A'], '2026-11-16T00:00:00Z'); // pull, 16 Nov 07:00

      expect(sent(asked)).toEqual([
        ['partner-reread-stuck-orders:involve:2026-11-15', 'A'],
        ['partner-reread-stuck-orders:involve:2026-11-16', 'B, A'],
      ]);
      expect(asked[asked.length - 1]).toMatchObject({
        occurrenceId: 'partner-reread-stuck-orders:involve:2026-11-16',
        status: 'skipped_duplicate',
      });
    });

    it('(c) an order not seen failing within the 36-hour window is not named, and is forgotten', async () => {
      const { health, asked } = build();
      await run(health, 'involve', ['A'], '2026-11-15T00:00:00Z');
      await run(health, 'involve', ['A'], '2026-11-15T12:00:00Z'); // A stuck, emailed
      await run(health, 'involve', ['B'], '2026-11-16T06:00:00Z');
      // 38 hours after A last failed: A is past the window.
      await run(health, 'involve', ['B'], '2026-11-17T02:00:00Z');

      expect(sent(asked)).toEqual([
        ['partner-reread-stuck-orders:involve:2026-11-15', 'A'],
        ['partner-reread-stuck-orders:involve:2026-11-17', 'B'],
      ]);
      const row = await healthModel.collection.findOne({
        _id: 'involve',
      } as never);
      const kept = (row?.failed_orders ?? []) as Array<{
        conversion_id: string;
      }>;
      expect(kept.map((order) => order.conversion_id)).toEqual(['B']);
    });

    it('(d) each partner has its own email: stuck orders of Involve and of Optimise on the same Bangkok day are both sent, each naming only its own', async () => {
      const { health, asked } = build();
      await run(health, 'involve', ['A'], '2026-11-15T00:00:00Z');
      await run(health, 'optimise', ['O-1'], '2026-11-14T20:30:00Z');
      await run(health, 'involve', ['A'], '2026-11-15T12:00:00Z');
      await run(health, 'optimise', ['O-1'], '2026-11-15T13:00:00Z');

      expect(sent(asked)).toEqual([
        ['partner-reread-stuck-orders:involve:2026-11-15', 'A'],
        ['partner-reread-stuck-orders:optimise:2026-11-15', 'O-1'],
      ]);
    });

    it('(e) an order that a later run saved is no longer named, and its stored failure is cleared (review of #6559, probe S4)', async () => {
      const { health, asked } = build();
      /** A run in which `failedIds` failed and `savedIds` were saved. */
      const mixed = (failedIds: string[], savedIds: string[], iso: string) =>
        health.recordRun(
          'involve',
          {
            kind: 'ok',
            ingested: 10 + failedIds.length,
            failedOrders: failedIds,
            savedOrders: savedIds,
          },
          at(iso),
        );
      // The server runs on UTC. X and Y each fail twice; the 16 Nov email
      // names both.
      await mixed(['X', 'Y'], [], '2026-11-15T12:00:00Z'); // pull, 15 Nov 19:00
      await mixed(['X', 'Y'], [], '2026-11-15T20:30:00Z'); // re-read, 16 Nov 03:30
      // X is saved by the next three runs; Y keeps failing.
      await mixed(['Y'], ['X'], '2026-11-16T00:00:00Z'); // pull, 16 Nov 07:00
      await mixed(['Y'], ['X'], '2026-11-16T12:00:00Z'); // pull, 16 Nov 19:00
      await mixed(['Y'], ['X'], '2026-11-16T20:30:00Z'); // re-read, 17 Nov 03:30

      expect(sent(asked)).toEqual([
        ['partner-reread-stuck-orders:involve:2026-11-16', 'X, Y'],
        // X was saved: it is not reported as an order that could not be saved.
        ['partner-reread-stuck-orders:involve:2026-11-17', 'Y'],
      ]);
      const row = await healthModel.collection.findOne({
        _id: 'involve',
      } as never);
      const kept = (row?.failed_orders ?? []) as Array<{
        conversion_id: string;
      }>;
      expect(kept.map((order) => order.conversion_id)).toEqual(['Y']);
    });
  },
);
