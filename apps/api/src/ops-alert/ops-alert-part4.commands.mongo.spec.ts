import { readFileSync } from 'node:fs';
import path from 'node:path';

import mongoose, { type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import { MongoAlertLedgerAdapter } from './alert-ledger.mongo.adapter';
import { OpsAlertService } from './ops-alert.service';
import { MongoPartnerOrderNoticeAdapter } from './partner-order-notice.mongo.adapter';
import { PartnerOrderNoticeService } from './partner-order-notice.service';
import {
  OpsAlertDelivery,
  OpsAlertDeliverySchema,
} from './schemas/ops-alert-delivery.schema';
import {
  PartnerOrderNotice,
  PartnerOrderNoticeSchema,
} from './schemas/partner-order-notice.schema';

/**
 * The driver commands these two services send after the move (#6401 Part 4).
 * `$db`, `lsid` and `txnNumber` are already dropped by the summary. Dates are
 * pinned so `createdAt`, `updatedAt` and `sent_at` stay the same bytes.
 */
const EXPECTED = JSON.parse(
  readFileSync(path.join(__dirname, 'ops-alert-part4.commands.json'), 'utf8'),
) as Record<string, unknown>;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const NOW = new Date('2026-11-16T05:00:00.000Z');
const FROM = new Date('2026-11-16T00:00:00.000Z');
const TO = new Date('2026-11-17T00:00:00.000Z');
const EARLIER = new Date('2026-11-16T04:00:00.000Z');

const WITHDRAWAL_VARS = {
  amount: '1,500.00',
  currency: 'THB',
  method: 'bank_transfer',
};

function alertsWith(
  ledger: MongoAlertLedgerAdapter,
  sendEmail: () => Promise<{ providerMessageId: string }>,
): OpsAlertService {
  return new OpsAlertService(
    ledger,
    { sendEmail } as never,
    { renderOpsAlert: async () => '<p>ok</p>' } as never,
    { recipientsFor: async () => ['ops@example.test'] } as never,
    {
      get: (key: string) =>
        key === 'env.OPS_ALERT_EMAIL' ? 'ops@example.test' : undefined,
    } as never,
  );
}

describeLocalMongo(
  'alert ledger and partner notices send the commands they sent before the move (#6401)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    const seen: unknown[] = [];

    beforeAll(async () => {
      const database = `ops_alert_part4_commands_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        // The driver puts a find sort on the command as a Map. The shared
        // summary walks objects with Object.entries, which drops Map entries,
        // so a real `{ received_at: -1 }` would be pinned as `{}`.
        const command = {
          ...(event.command as Record<string, unknown>),
        };
        if (command.sort instanceof Map) {
          command.sort = Object.fromEntries(command.sort);
        }
        for (const row of summarizeMongoCommand(event.commandName, command)) {
          const collection = (row as { collection?: unknown }).collection;
          if (
            collection === 'opsalertdeliveries' ||
            collection === 'partner_order_notices'
          ) {
            seen.push(row);
          }
        }
      });
      const deliveries = connection.model(
        OpsAlertDelivery.name,
        OpsAlertDeliverySchema,
      );
      const notices = connection.model(
        PartnerOrderNotice.name,
        PartnerOrderNoticeSchema,
      );
      await deliveries.createCollection();
      await notices.createCollection();
      await deliveries.createIndexes();
      await notices.createIndexes();
      jest.useFakeTimers({
        now: NOW,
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
      const ledger = new MongoAlertLedgerAdapter(deliveries as never);
      const sending = alertsWith(ledger, async () => ({
        providerMessageId: 'msg-ops-1',
      }));
      const failing = alertsWith(ledger, async () => {
        throw new Error('transport down');
      });
      const noticeService = new PartnerOrderNoticeService(
        new MongoPartnerOrderNoticeAdapter(notices as never),
      );

      const take = (name: string): void => {
        expect(seen.splice(0)).toEqual(EXPECTED[name]);
      };

      seen.length = 0;
      const sent = await sending.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'occ-plain',
        vars: WITHDRAWAL_VARS,
      });
      expect(sent.status).toBe('sent');
      take('claimSent');

      const batched = await sending.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'occ-batch',
        batchSize: 4,
        vars: WITHDRAWAL_VARS,
      });
      expect(batched.status).toBe('sent');
      take('claimBatched');

      const failed = await failing.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'occ-fail',
        vars: WITHDRAWAL_VARS,
      });
      expect(failed.status).toBe('failed');
      take('claimFailed');

      const duplicate = await sending.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'occ-plain',
        vars: WITHDRAWAL_VARS,
      });
      expect(duplicate.status).toBe('skipped_duplicate');
      take('claimDuplicate');

      await noticeService.record({
        partner: 'involve',
        outcome: 'saved',
        reason: 'saved',
        conversion_id: 'conv-1',
        offer_id: 12,
        conversion_status: 'pending',
        received_at: NOW,
      });
      take('noticeSaved');

      await noticeService.record({
        partner: 'involve',
        outcome: 'dropped',
        reason: 'postback_awaits_pull',
        conversion_id: 'conv-2',
        received_at: EARLIER,
      });
      take('noticeAwaiting');

      const latest = await noticeService.latestReceivedAt('involve');
      expect(latest).toEqual(NOW);
      take('latest');

      const totals = await noticeService.totalsBetween('involve', FROM, TO);
      expect(totals.saved).toBe(1);
      expect(totals.dropped).toBe(1);
      take('totals');

      const awaiting = await noticeService.awaitingPullBetween(
        'involve',
        FROM,
        TO,
      );
      expect(awaiting.postbacks).toBe(1);
      expect(awaiting.orders).toEqual([
        { conversion_id: 'conv-2', latest_at: EARLIER },
      ]);
      take('awaiting');
    });

    afterAll(async () => {
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    it('matched the captured commands', () => {
      expect(EXPECTED.claimSent).toBeDefined();
    });
  },
);
