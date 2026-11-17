import { readFileSync } from 'node:fs';
import path from 'node:path';

import mongoose, { type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import { MongoShopOrdersWatchRunsAdapter } from './shop-orders-watch-runs.mongo.adapter';
import { shopOrdersWatchWindows } from './shop-orders-watch';
import { ShopOrdersWatchRunsService } from './shop-orders-watch-runs.service';
import {
  ShopOrdersWatchRun,
  ShopOrdersWatchRunSchema,
} from './schemas/shop-orders-watch-run.schema';
import { MongoUntaggedOrderAlertSettingsAdapter } from './untagged-order-alert-settings.mongo.adapter';
import { UntaggedOrderAlertSettingsService } from './untagged-order-alert-settings.service';
import {
  UntaggedOrderAlertSettings,
  UntaggedOrderAlertSettingsSchema,
} from './schemas/untagged-order-alert-settings.schema';

/**
 * The driver commands these two services send after the move (#6401 Part 5).
 * `$db`, `lsid` and `txnNumber` are already dropped by the summary. Dates are
 * pinned so `createdAt` and `updatedAt` stay the same bytes. A find sort is
 * copied out of its Map before the summary, which walks objects with
 * `Object.entries` and would otherwise pin the sort as `{}`.
 */
const EXPECTED = JSON.parse(
  readFileSync(path.join(__dirname, 'ops-alert-part5.commands.json'), 'utf8'),
) as Record<string, unknown>;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const NOW = new Date('2026-11-16T05:00:00.000Z');
const RUN_AT = new Date('2026-10-28T17:30:00.000Z');

describeLocalMongo(
  'untagged settings and watch runs send the commands they sent before the move (#6401)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    const seen: unknown[] = [];

    beforeAll(async () => {
      const database = `ops_alert_part5_commands_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        const command = { ...(event.command as Record<string, unknown>) };
        if (command.sort instanceof Map) {
          command.sort = Object.fromEntries(command.sort);
        }
        for (const row of summarizeMongoCommand(event.commandName, command)) {
          const collection = (row as { collection?: unknown }).collection;
          if (
            collection === 'untagged_order_alert_settings' ||
            collection === 'shop_orders_watch_runs'
          ) {
            seen.push(row);
          }
        }
      });
      const settings = connection.model(
        UntaggedOrderAlertSettings.name,
        UntaggedOrderAlertSettingsSchema,
      );
      const runs = connection.model(
        ShopOrdersWatchRun.name,
        ShopOrdersWatchRunSchema,
      );
      await settings.createCollection();
      await runs.createCollection();
      await settings.createIndexes();
      await runs.createIndexes();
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
      const settingsService = new UntaggedOrderAlertSettingsService(
        new MongoUntaggedOrderAlertSettingsAdapter(settings as never),
      );
      const runsService = new ShopOrdersWatchRunsService(
        new MongoShopOrdersWatchRunsAdapter(runs as never),
      );
      const take = (name: string): void => {
        expect(seen.splice(0)).toEqual(EXPECTED[name]);
      };
      const windows = shopOrdersWatchWindows(RUN_AT);
      const record = {
        ranAt: RUN_AT,
        mode: 'dry-run' as const,
        status: 'dry_run' as const,
        windows,
        programmes: 1,
        rows: [
          {
            source: 'involve',
            offer_id: 1001,
            shop: 'Shopee',
            verdict: 'flagged' as const,
            baselineTaps: 2000,
            recentTaps: 1000,
            baselineOrders: 1660,
            recentOrders: 630,
            expected: 830,
            z: 5.67,
            dropShare: 0.241,
          },
        ],
      };

      seen.length = 0;
      const absent = await settingsService.read();
      expect(absent.source).toBe('env_fallback');
      take('settingsReadAbsent');

      const empty = await runsService.read();
      expect(empty.runs).toEqual([]);
      expect(empty.run).toBeNull();
      take('watchReadEmpty');

      const created = await settingsService.update(
        { weekly_threshold: 7, alert_enabled: true },
        'admin-1',
      );
      expect(created.source).toBe('stored');
      take('settingsCreate');

      const stored = await settingsService.read();
      expect(stored).toEqual({
        weekly_threshold: 7,
        alert_enabled: true,
        source: 'stored',
      });
      take('settingsReadStored');

      const updated = await settingsService.update(
        { weekly_threshold: 9 },
        'admin-2',
      );
      expect(updated.weekly_threshold).toBe(9);
      take('settingsUpdate');

      await runsService.recordRun(record);
      take('watchSave');

      const listed = await runsService.read();
      expect(listed.runs).toHaveLength(1);
      expect(listed.run).not.toBeNull();
      take('watchReadNewest');

      const asked = await runsService.read('2026-01-01');
      expect(asked.run).toBeNull();
      take('watchReadAskedDay');

      await runsService.recordRun({
        ...record,
        mode: 'apply',
        status: 'sent',
        tapReadReason: 'timeout',
      });
      take('watchSaveReplace');
    });

    afterAll(async () => {
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    it('matched the captured commands', () => {
      expect(EXPECTED.settingsCreate).toBeDefined();
    });
  },
);
