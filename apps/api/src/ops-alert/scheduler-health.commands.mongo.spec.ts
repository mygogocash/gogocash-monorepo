import { readFileSync } from 'node:fs';
import path from 'node:path';

import mongoose, { type Connection } from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { summarizeMongoCommand } from 'src/test-support/recorded-service-call';

import { MongoSchedulerHealthAdapter } from './scheduler-health.mongo.adapter';
import { ScheduledFlowHealthService } from './scheduled-flow-health.service';
import {
  ScheduledFlowHealth,
  ScheduledFlowHealthSchema,
} from './schemas/scheduled-flow-health.schema';
import {
  SchedulerHeartbeat,
  SchedulerHeartbeatSchema,
} from './schemas/scheduler-heartbeat.schema';
import { SchedulerHeartbeatWatchdogService } from './scheduler-heartbeat-watchdog.service';
import { SchedulerHeartbeatWriter } from './scheduler-heartbeat.writer';
import { SchedulerHealthyDigestService } from './scheduler-healthy-digest.service';

/**
 * The driver commands captured on the unchanged services, with the writer's
 * random owner token masked. After the move the same calls must send them
 * again. `$db`, `lsid` and `txnNumber` are already dropped by the summary.
 */
const EXPECTED = JSON.parse(
  readFileSync(path.join(__dirname, 'scheduler-health.commands.json'), 'utf8'),
) as Record<string, unknown>;

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;
const NOW = new Date('2026-11-16T05:00:00.000Z');

function maskToken(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value).replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      'owner-token',
    ),
  );
}

describeLocalMongo(
  'scheduler-health calls send the commands they sent before the move (#6401)',
  () => {
    jest.setTimeout(60_000);
    let connection: Connection;
    let priorServiceName: string | undefined;
    const seen: unknown[] = [];

    beforeAll(async () => {
      const database = `scheduler_health_commands_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      connection.getClient().on('commandStarted', (event) => {
        for (const row of summarizeMongoCommand(
          event.commandName,
          event.command as Record<string, unknown>,
        )) {
          const collection = (row as { collection?: unknown }).collection;
          if (
            collection === 'scheduler_heartbeats' ||
            collection === 'scheduled_flow_health'
          ) {
            seen.push(row);
          }
        }
      });
      const heartbeats = connection.model(
        SchedulerHeartbeat.name,
        SchedulerHeartbeatSchema,
      );
      const flows = connection.model(
        ScheduledFlowHealth.name,
        ScheduledFlowHealthSchema,
      );
      await heartbeats.createCollection();
      await flows.createCollection();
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
      priorServiceName = process.env.RAILWAY_SERVICE_NAME;
      process.env.RAILWAY_SERVICE_NAME = 'recorded-worker';
      const adapter = new MongoSchedulerHealthAdapter(
        heartbeats as never,
        flows as never,
      );
      const writer = new SchedulerHeartbeatWriter(adapter);
      const flowHealth = new ScheduledFlowHealthService(adapter);
      const watchdog = new SchedulerHeartbeatWatchdogService(adapter, {
        dispatch: async () => ({ status: 'sent' }),
      } as never);
      const digest = new SchedulerHealthyDigestService(adapter, {
        dispatch: async () => ({ status: 'sent' }),
      } as never);

      seen.length = 0;
      await writer.beat(NOW);
      expect(maskToken(seen.splice(0))).toEqual(EXPECTED.beat);

      await flowHealth.record('daily_points', async () => 'ok', NOW);
      expect(maskToken(seen.splice(0))).toEqual(EXPECTED.flowOk);

      await flowHealth
        .record(
          'daily_points',
          async () => {
            throw new Error('recorded flow failure');
          },
          NOW,
        )
        .catch((error: unknown) => {
          if (
            !(error instanceof Error) ||
            error.message !== 'recorded flow failure'
          ) {
            throw error;
          }
        });
      expect(maskToken(seen.splice(0))).toEqual(EXPECTED.flowFail);

      await watchdog.checkAndAlert(NOW);
      expect(maskToken(seen.splice(0))).toEqual(EXPECTED.watch);

      await digest.sendIfHealthy(NOW);
      expect(maskToken(seen.splice(0))).toEqual(EXPECTED.healthy);
    });

    afterAll(async () => {
      if (priorServiceName === undefined)
        delete process.env.RAILWAY_SERVICE_NAME;
      else process.env.RAILWAY_SERVICE_NAME = priorServiceName;
      jest.useRealTimers();
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
    });

    it('matched the captured commands', () => {
      expect(EXPECTED.beat).toBeDefined();
    });
  },
);
