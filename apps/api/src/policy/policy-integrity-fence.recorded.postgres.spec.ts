import path from 'node:path';

import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';

import { PostgresPolicyIntegrityFenceAdapter } from './policy-integrity-fence.postgres.adapter';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
import {
  POLICY_RECORDED_AT,
  assertAllPolicyStepsReplayed,
  bootPgPolicySchema,
  describePgPolicyRecorded,
  insertPgPolicyIntegrityState,
  pgPolicyRecordedServiceCalls,
  thrownHttpOrError,
} from './testing/postgres-policy-recording-kit';

const RECORDINGS_DIR = path.join(
  __dirname,
  '../test-support/recorded/policy-integrity-fence',
);
const STATE_ID = new Types.ObjectId('646200000000000000000041');

describePgPolicyRecorded(
  'policy integrity fence, PG19 recorded parity (#6462 Part 2)',
  () => {
    jest.setTimeout(120_000);
    const schema = 'public';
    let pool: Pool;
    let closeDb: () => Promise<void>;
    let tx: PostgresTransactionAdapter;
    let warm: PolicyIntegrityFenceService;

    const replay = pgPolicyRecordedServiceCalls(RECORDINGS_DIR);

    function makeService(): PolicyIntegrityFenceService {
      const adapter = new PostgresPolicyIntegrityFenceAdapter(pool);
      return new PolicyIntegrityFenceService(adapter, adapter as never, tx);
    }

    async function resetMarker(epoch = 0): Promise<void> {
      await pool.query(`DELETE FROM "${schema}".policy_integrity_states`);
      await insertPgPolicyIntegrityState(pool, schema, {
        _id: STATE_ID,
        key: 'category-integrity',
        status: 'ready',
        migration_version: 2,
        write_epoch: epoch,
        createdAt: POLICY_RECORDED_AT,
        updatedAt: POLICY_RECORDED_AT,
      });
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: POLICY_RECORDED_AT,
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
      const booted = await bootPgPolicySchema();
      pool = booted.pool;
      closeDb = booted.close;
      tx = new PostgresTransactionAdapter(pool);
      await resetMarker(0);
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        assertAllPolicyStepsReplayed(
          replay.unreplayed,
          'policy-integrity-fence',
        );
      } finally {
        if (closeDb) await closeDb();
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
            return thrownHttpOrError(error);
          }
        },
        async () => {
          await pool.query(`DELETE FROM "${schema}".policy_integrity_states`);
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
            return thrownHttpOrError(error);
          }
        },
        async () => {
          await resetMarker(0);
          await pool.query(
            `DROP INDEX IF EXISTS "${schema}".policy_category_id_1`,
          );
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
          const value = await makeService().withIntegrityMutationWithTx(
            async () => 'fenced',
          );
          return { ok: true, value };
        },
        async () => {
          await pool.query(
            `CREATE INDEX IF NOT EXISTS policy_category_id_1 ON "${schema}".offers (policy_category_id)`,
          );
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
          await tx.run(async (token) => {
            await service.fenceReady(token);
          });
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
            await makeService().withIntegrityMutationWithTx(async () => {
              throw new Error('writer failed after the fence');
            });
            return { ok: true };
          } catch (error) {
            return thrownHttpOrError(error);
          }
        },
        () => resetMarker(0),
      );
    });
  },
);
