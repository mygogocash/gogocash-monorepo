import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { conversionLifecyclePayloadHash } from 'src/quest-task-engine/conversion-lifecycle.service';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeMemberMergeLateSweepContract,
  type LateSweepConversionSeed,
  type LateSweepMergeSeed,
  type LateSweepUserSeed,
  type LateSweepWalletAdjustmentSeed,
  type MemberMergeLateSweepContractHarness,
} from './member-merge-late-sweep.port.contract';
import { PostgresMemberMergeLateSweepAdapter } from './member-merge-late-sweep.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[member-merge-late-sweep postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}"."member_merges" AS
    SELECT
      NULL::text AS id,
      NULL::text AS merge_id,
      NULL::text AS status,
      NULL::text AS kept_user_id,
      NULL::text AS closed_user_id,
      NULL::timestamptz AS merged_at,
      NULL::boolean AS late_sweep_due,
      NULL::timestamptz AS late_sweep_lease_until,
      NULL::text AS late_sweep_lease_token,
      NULL::integer AS late_sweep_attempts
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1
  `);
}

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): MemberMergeLateSweepContractHarness {
  return {
    port: (appendRequired) =>
      new PostgresMemberMergeLateSweepAdapter(pool, { appendRequired }, schema),
    brokenPort: (appendRequired) =>
      new PostgresMemberMergeLateSweepAdapter(
        pool,
        { appendRequired },
        brokenSchema,
      ),
    reset: async () => {
      await pool.query(
        `TRUNCATE "${schema}".wallet_adjustments, "${schema}".conversions, "${schema}".member_merges, "${schema}".users CASCADE`,
      );
    },
    seedUsers: async (rows: readonly LateSweepUserSeed[]) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".users (id, id_firebase, merged_into_user_id)
           VALUES ($1, $2, $3)`,
          [row.id, `fb-${row.id}`, row.merged_into_user_id ?? null],
        );
      }
    },
    seedMerges: async (rows: readonly LateSweepMergeSeed[]) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".member_merges (
            id, merge_id, status, kept_user_id, closed_user_id,
            merged_by_id, merged_by_label, reason, started_at, merged_at,
            moved, late_sweep_due, late_sweep_lease_until, late_sweep_lease_token,
            late_sweep_attempts, late_sweep_moved
          ) VALUES (
            $1, $2, $3, $4, $5,
            'admin-1', 'Admin One', 'test', $6::timestamptz, $6::timestamptz,
            '{}'::jsonb, $7, $8::timestamptz, $9,
            $10, $11
          )`,
          [
            row.id,
            row.merge_id,
            row.status,
            row.kept_user_id,
            row.closed_user_id,
            row.merged_at.toISOString(),
            row.late_sweep_due,
            row.late_sweep_lease_until
              ? row.late_sweep_lease_until.toISOString()
              : null,
            row.late_sweep_lease_token ?? null,
            row.late_sweep_attempts ?? null,
            row.late_sweep_moved ?? null,
          ],
        );
      }
    },
    seedConversions: async (rows: readonly LateSweepConversionSeed[]) => {
      const dt = new Date('2026-11-05T00:00:00.000Z');
      for (const row of rows) {
        const status = row.conversion_status ?? 'pending';
        const saleAmount = row.sale_amount ?? 100;
        const payout = row.payout ?? 10;
        const payloadHash =
          row.lifecycle_payload_hash !== undefined
            ? row.lifecycle_payload_hash
            : conversionLifecyclePayloadHash({
                source: 'involve',
                offer_id: 100,
                merchant_id: 1,
                provider_conversion_id: `pc-${row.conversion_id}`,
                conversion_status: status,
                user_id: row.user_id ?? undefined,
                aff_sub1: row.aff_sub1 ?? undefined,
                datetime_conversion: dt,
                currency: 'THB',
                sale_amount: saleAmount,
                payout,
              });
        await pool.query(
          `INSERT INTO "${schema}".conversions (
            id, conversion_id, provider_conversion_id, offer_id, offer_name,
            merchant_id, source, user_id, user_id_kind, aff_sub1, merged_from_user_id,
            conversion_status, datetime_conversion, currency, sale_amount, payout,
            lifecycle_transition_version, lifecycle_payload_hash
          ) VALUES (
            $1, $2, $3, 100, 'Shop One',
            1, 'involve', $4, $5, $6, $7,
            $8, $9::timestamptz, 'THB', $10, $11,
            $12, $13
          )`,
          [
            row.id,
            row.conversion_id,
            `pc-${row.conversion_id}`,
            row.user_id ?? null,
            row.user_id ? 'objectid' : 'absent',
            row.aff_sub1 ?? null,
            row.merged_from_user_id ?? null,
            status,
            dt.toISOString(),
            saleAmount,
            payout,
            row.lifecycle_transition_version ?? null,
            payloadHash,
          ],
        );
      }
    },
    seedWalletAdjustments: async (
      rows: readonly LateSweepWalletAdjustmentSeed[],
    ) => {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}".wallet_adjustments (
            id, user_id, type, amount, currency, reason,
            admin_id, admin_name, idempotency_key, idempotency_effect_hash
          ) VALUES (
            $1, $2, 'credit', $3, 'THB', 'late line',
            'admin-1', 'Admin One', $4, $5
          )`,
          [
            row.id,
            row.user_id,
            row.amount ?? 10,
            row.idempotency_key,
            `hash-${row.id}`,
          ],
        );
      }
    },
    findMerge: async (mergeId: string) => {
      const res = await pool.query<{
        merge_id: string;
        late_sweep_due: boolean | null;
        late_sweep_attempts: number | null;
        late_sweep_moved: number | null;
        late_sweep_last_error: string | null;
        late_sweep_cleared_at_iso: string | null;
        audit: Record<string, unknown> | null;
        moved_ids: Record<string, unknown> | null;
      }>(
        `SELECT
          merge_id,
          late_sweep_due,
          late_sweep_attempts,
          late_sweep_moved,
          late_sweep_last_error,
          to_char(late_sweep_cleared_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS late_sweep_cleared_at_iso,
          audit,
          moved_ids
        FROM "${schema}".member_merges
        WHERE merge_id = $1`,
        [mergeId],
      );
      const row = res.rows[0];
      if (!row) return null;
      return {
        merge_id: row.merge_id,
        late_sweep_due: row.late_sweep_due,
        late_sweep_attempts:
          row.late_sweep_attempts !== null
            ? Number(row.late_sweep_attempts)
            : null,
        late_sweep_moved:
          row.late_sweep_moved !== null ? Number(row.late_sweep_moved) : null,
        late_sweep_last_error: row.late_sweep_last_error,
        late_sweep_cleared_at: row.late_sweep_cleared_at_iso
          ? new Date(row.late_sweep_cleared_at_iso)
          : null,
        audit: row.audit,
        moved_ids: row.moved_ids,
      };
    },
    findConversion: async (id: string) => {
      const res = await pool.query<{
        id: string;
        user_id: string | null;
        aff_sub1: string | null;
        merged_from_user_id: string | null;
        lifecycle_payload_hash: string | null;
      }>(
        `SELECT id, user_id, aff_sub1, merged_from_user_id, lifecycle_payload_hash
         FROM "${schema}".conversions WHERE id = $1`,
        [id],
      );
      return res.rows[0] ?? null;
    },
    findWalletAdjustment: async (id: string) => {
      const res = await pool.query<{ id: string; user_id: string }>(
        `SELECT id, user_id FROM "${schema}".wallet_adjustments WHERE id = $1`,
        [id],
      );
      return res.rows[0] ?? null;
    },
  };
}

describePostgres(
  'PostgresMemberMergeLateSweepAdapter contract on PostgreSQL (Wave 3E)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('mergesweep');
      brokenSchema = await server.createSchema('mergesweepbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    it('refuses an invalid schema identifier', () => {
      expect(
        () =>
          new PostgresMemberMergeLateSweepAdapter(
            {} as Pool,
            { appendRequired: jest.fn() },
            'bad-schema!',
          ),
      ).toThrow(/schema/i);
    });

    describeMemberMergeLateSweepContract('PostgreSQL', () =>
      createHarness(pool, schema, brokenSchema),
    );

    it('strips aff_sub1 and merged_from_user_id from conversions.stored_absent_keys and stored_null_keys on move', async () => {
      const closedId = new Types.ObjectId().toHexString();
      const targetId = new Types.ObjectId().toHexString();
      const mergeId = new Types.ObjectId().toHexString();
      const convId = new Types.ObjectId().toHexString();
      const harness = createHarness(pool, schema, brokenSchema);

      await harness.reset();
      await harness.seedUsers([
        { id: targetId },
        {
          id: closedId,
          merged_into_user_id: targetId,
        },
      ]);
      await harness.seedMerges([
        {
          id: mergeId,
          merge_id: `merge-${mergeId}`,
          status: 'done',
          kept_user_id: targetId,
          closed_user_id: closedId,
          merged_at: new Date('2026-11-05T00:00:00.000Z'),
          late_sweep_due: true,
        },
      ]);
      await harness.seedConversions([
        {
          id: convId,
          conversion_id: 88001,
          user_id: closedId,
          aff_sub1: closedId,
        },
      ]);
      await pool.query(
        `UPDATE "${schema}".conversions
         SET stored_absent_keys = ARRAY['merged_from_user_id', 'updatedAt'],
             stored_null_keys = ARRAY['merged_from_user_id']
         WHERE id = $1`,
        [convId],
      );

      const port = harness.port(jest.fn().mockResolvedValue(undefined));
      const res = await port.sweepDue(new Date());
      expect(res).toEqual({ swept: 1, cleared: 1, moved: 1, failures: [] });

      const after = await pool.query<{
        user_id: string | null;
        aff_sub1: string | null;
        merged_from_user_id: string | null;
        stored_absent_keys: string[] | null;
        stored_null_keys: string[] | null;
      }>(
        `SELECT user_id, aff_sub1, merged_from_user_id, stored_absent_keys, stored_null_keys
         FROM "${schema}".conversions WHERE id = $1`,
        [convId],
      );
      expect(after.rows[0].user_id).toBe(targetId);
      expect(after.rows[0].aff_sub1).toBe(closedId);
      expect(after.rows[0].merged_from_user_id).toBe(closedId);
      expect(after.rows[0].stored_absent_keys).toBeNull();
      expect(after.rows[0].stored_null_keys).toBeNull();
    });

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(4);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeMemberMergeLateSweepContract(`PostgreSQL, ${ZONE}`, () =>
        createHarness(zonedPool, schema, brokenSchema),
      );
    });
  },
);
