import path from 'node:path';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { EffectSource } from 'src/test-support/recorded-response';
import { changedRowsIn } from 'src/test-support/recorded-rows';
import {
  loggerWarningLog,
  recordedServiceCalls,
  summarizeMongoCommand,
} from 'src/test-support/recorded-service-call';

import { MongoPolicyIntegrityFenceAdapter } from './policy-integrity-fence.mongo.adapter';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
import {
  PolicyCategorySource,
  PolicyCategorySourceSchema,
} from './schemas/policy-category-source.schema';
import {
  PolicyIntegrityState,
  PolicyIntegrityStateSchema,
} from './schemas/policy-integrity-state.schema';
import {
  PolicyLifecycleCommand,
  PolicyLifecycleCommandSchema,
} from './schemas/policy-lifecycle-command.schema';
import {
  PolicyMediaAssetRegistry,
  PolicyMediaAssetRegistrySchema,
} from './schemas/policy-media-asset-registry.schema';
import {
  PolicyMediaCleanup,
  PolicyMediaCleanupSchema,
} from './schemas/policy-media-cleanup.schema';
import {
  PolicyMediaWriteCommand,
  PolicyMediaWriteCommandSchema,
} from './schemas/policy-media-write-command.schema';
import { Policy, PolicySchema } from './schemas/policy.schema';

/**
 * #6462 Part 2. The route recordings (#6635) answer HTTP. They do not pin
 * what `PolicyIntegrityFenceService` itself returns, warns and writes:
 * a cold readiness check, the 10s cache, a missing marker, a missing index,
 * a caller-owned session, and a mutation that rolls back. Recorded on the
 * service before the port move. Commands drop `lsid`, `txnNumber` and `$db`.
 * `listIndexes` is sorted by collection so the parallel inventory stays stable.
 * Driver heartbeats (a hello that waits or carries a topologyVersion) are not
 * the service's probe.
 *
 * 12:00 on 15 Nov 2026 in Bangkok is the frozen clock.
 */
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const STATE_ID = new Types.ObjectId('646200000000000000000041');
const STATES = 'policy_integrity_states';

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

function thrown(error: unknown): unknown {
  if (error instanceof HttpException) {
    return {
      ok: false,
      name: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

/** The fence's own commands, plus the row-effect read that follows them. */
function fenceCommandLog(connection: () => Connection): EffectSource {
  const seen: Array<Record<string, unknown>> = [];
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const command = event.command;
        if (event.commandName === 'hello') {
          if (
            command.maxAwaitTimeMS !== undefined ||
            command.topologyVersion !== undefined
          ) {
            return;
          }
          seen.push({ op: 'hello' });
          return;
        }
        if (event.commandName === 'listIndexes') {
          seen.push({
            op: 'listIndexes',
            collection: command.listIndexes,
          });
          return;
        }
        for (const row of summarizeMongoCommand(event.commandName, command)) {
          const collection = (row as { collection?: unknown }).collection;
          if (collection === STATES) seen.push(row as Record<string, unknown>);
        }
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) {
        client().off('commandStarted', listener);
        listener = undefined;
      }
      const rows = seen.splice(0);
      const lists = rows
        .filter((row) => row.op === 'listIndexes')
        .sort((a, b) =>
          String(a.collection).localeCompare(String(b.collection)),
        );
      const first = rows.findIndex((row) => row.op === 'listIndexes');
      if (first < 0) return rows;
      const before = rows
        .slice(0, first)
        .filter((row) => row.op !== 'listIndexes');
      const after = rows.slice(first).filter((row) => row.op !== 'listIndexes');
      return [...before, ...lists, ...after];
    },
  };
}

describeLocalMongo(
  'policy integrity fence, recorded service output (#6462 Part 2)',
  () => {
    jest.setTimeout(120_000);
    const database = `recorded_policy_fence_${process.pid}_${Date.now()}`;
    let connection: Connection;
    let categories: Model<Category>;
    let offers: Model<Offer>;
    let policies: Model<Policy>;
    let sources: Model<PolicyCategorySource>;
    let states: Model<PolicyIntegrityState>;
    let commands: Model<PolicyLifecycleCommand>;
    let writeCommands: Model<PolicyMediaWriteCommand>;
    let cleanups: Model<PolicyMediaCleanup>;
    let registries: Model<PolicyMediaAssetRegistry>;
    let warm: PolicyIntegrityFenceService;

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/policy-integrity-fence'),
      {
        effects: {
          warnings: loggerWarningLog(),
          states: changedRowsIn(conn, STATES),
          commands: fenceCommandLog(conn),
        },
      },
    );

    function makeService(): PolicyIntegrityFenceService {
      const adapter = new MongoPolicyIntegrityFenceAdapter(
        connection,
        categories,
        offers,
        policies,
        sources,
        states,
        commands,
        writeCommands,
        cleanups,
        registries,
      );
      return new PolicyIntegrityFenceService(
        adapter,
        adapter,
        new MongoTransactionAdapter(connection),
      );
    }

    async function resetMarker(epoch = 0): Promise<void> {
      await states.collection.deleteMany({});
      await states.collection.insertOne({
        _id: STATE_ID,
        key: 'category-integrity',
        status: 'ready',
        migration_version: 2,
        write_epoch: epoch,
        createdAt: RECORDED_AT,
        updatedAt: RECORDED_AT,
      });
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
          serverSelectionTimeoutMS: 10_000,
        })
        .asPromise();
      categories = connection.model(Category.name, CategorySchema);
      offers = connection.model(Offer.name, OfferSchema);
      policies = connection.model(Policy.name, PolicySchema);
      sources = connection.model(
        PolicyCategorySource.name,
        PolicyCategorySourceSchema,
      );
      states = connection.model(
        PolicyIntegrityState.name,
        PolicyIntegrityStateSchema,
      );
      commands = connection.model(
        PolicyLifecycleCommand.name,
        PolicyLifecycleCommandSchema,
      );
      writeCommands = connection.model(
        PolicyMediaWriteCommand.name,
        PolicyMediaWriteCommandSchema,
      );
      cleanups = connection.model(
        PolicyMediaCleanup.name,
        PolicyMediaCleanupSchema,
      );
      registries = connection.model(
        PolicyMediaAssetRegistry.name,
        PolicyMediaAssetRegistrySchema,
      );
      await Promise.all(
        [
          categories,
          offers,
          policies,
          sources,
          states,
          commands,
          writeCommands,
          cleanups,
          registries,
        ].map(async (model) => {
          await model.createCollection();
          await model.createIndexes();
        }),
      );
      await resetMarker(0);
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      jest.useRealTimers();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    it('records a cold readiness check and the cached one that follows it', async () => {
      await replay(
        '01-assert-ready',
        { service: 'PolicyIntegrityFenceService', method: 'assertReady' },
        async () => {
          warm = makeService();
          await warm.assertReady();
        },
        () => resetMarker(0),
      );
      await replay(
        '02-assert-ready-cached',
        {
          service: 'PolicyIntegrityFenceService',
          method: 'assertReady',
          cached: true,
        },
        async () => {
          await warm.assertReady();
        },
      );
    });

    it('records a missing marker and a missing index', async () => {
      await replay(
        '03-assert-ready-marker-absent',
        {
          service: 'PolicyIntegrityFenceService',
          method: 'assertReady',
          force: true,
          marker: 'absent',
        },
        async () => {
          try {
            await makeService().assertReady(true);
            return { ok: true };
          } catch (error) {
            return thrown(error);
          }
        },
        async () => {
          await states.collection.deleteMany({});
        },
      );
      await replay(
        '04-assert-ready-index-missing',
        {
          service: 'PolicyIntegrityFenceService',
          method: 'assertReady',
          force: true,
          index: 'offers.policy_category_id_1',
        },
        async () => {
          try {
            await makeService().assertReady(true);
            return { ok: true };
          } catch (error) {
            return thrown(error);
          }
        },
        async () => {
          await resetMarker(0);
          await offers.collection.dropIndex('policy_category_id_1');
        },
      );
    });

    it('records a mutation, a caller-owned session, and a rollback', async () => {
      await replay(
        '05-with-integrity-mutation',
        {
          service: 'PolicyIntegrityFenceService',
          method: 'withIntegrityMutation',
        },
        async () => {
          const value = await makeService().withIntegrityMutation(
            async () => 'fenced',
          );
          return { ok: true, value };
        },
        async () => {
          await offers.createIndexes();
          await resetMarker(0);
        },
      );
      await replay(
        '06-fence-ready-in-caller-session',
        {
          service: 'PolicyIntegrityFenceService',
          method: 'fenceReady',
        },
        async () => {
          const service = makeService();
          const session = await connection.startSession();
          try {
            await session.withTransaction(async () => {
              await service.fenceReady(session);
            });
          } finally {
            await session.endSession();
          }
        },
        () => resetMarker(0),
      );
      await replay(
        '07-with-integrity-mutation-rolls-back',
        {
          service: 'PolicyIntegrityFenceService',
          method: 'withIntegrityMutation',
          writer: 'throws',
        },
        async () => {
          try {
            await makeService().withIntegrityMutation(async () => {
              throw new Error('writer failed after the fence');
            });
            return { ok: true };
          } catch (error) {
            return thrown(error);
          }
        },
        () => resetMarker(0),
      );
    });
  },
);
