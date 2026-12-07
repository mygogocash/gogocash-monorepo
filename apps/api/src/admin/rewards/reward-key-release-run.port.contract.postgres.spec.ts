import { randomBytes } from 'node:crypto';

import { Types } from 'mongoose';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import type { AdminActivityService } from '../activity/admin-activity.service';
import {
  describeRewardKeyReleaseRunContract,
  type RewardKeyReleaseRunHarness,
  type RewardKeyReleaseStore,
} from './reward-key-release-run.port.contract';
import { PostgresRewardKeyReleaseAdapter } from './reward-key-release.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[reward-key-release-run postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Pool = ReturnType<TestPostgres['newPool']>;

const TABLES = {
  refusals: 'reward_key_refusals',
  releases: 'reward_key_releases',
  users: 'users',
  conversions: 'conversions',
  walletAdjustments: 'wallet_adjustments',
  scheduledRewards: 'scheduled_rewards',
} as const;

const UTC_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';

function asIso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return value;
  return null;
}

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): RewardKeyReleaseRunHarness {
  const txPort = new DirectPgTransactionAdapter(pool);
  let activityRows: Array<Record<string, unknown>> = [];
  let activityFailure: Error | null = null;
  let nextConversionId = 50_000;

  const execFor = (tx?: TransactionToken): PgQueryExecutor =>
    tx ? postgresExecutorOf(tx) : toPgExecutor(pool);

  return {
    supportsRuntimeIndexBuild: false,
    supportsServiceTransactionSession: false,
    port: () => new PostgresRewardKeyReleaseAdapter(pool, schema),
    brokenPort: () => new PostgresRewardKeyReleaseAdapter(pool, brokenSchema),
    isStoreDownError: (error) =>
      error instanceof Error &&
      'code' in (error as unknown as Record<string, unknown>),
    transactions: () => txPort,
    activity: () =>
      ({
        appendRequired: async (input: {
          subject?: { entityId?: string };
          session?: unknown;
        }) => {
          if (activityFailure) throw activityFailure;
          activityRows.push({
            entity_id: input.subject?.entityId,
            in_transaction: Boolean(input.session),
          });
        },
      }) as unknown as Pick<AdminActivityService, 'appendRequired'>,
    failActivity: (error) => {
      activityFailure = error;
    },
    reset: async () => {
      activityRows = [];
      activityFailure = null;
      nextConversionId = 50_000;
      await pool.query(
        `TRUNCATE "${schema}".${TABLES.refusals},
                  "${schema}".${TABLES.releases},
                  "${schema}".${TABLES.users},
                  "${schema}".${TABLES.conversions},
                  "${schema}".${TABLES.walletAdjustments},
                  "${schema}".${TABLES.scheduledRewards} CASCADE`,
      );
    },
    store: async (name: RewardKeyReleaseStore, row, tx) => {
      if (name === 'activity') {
        activityRows.push(row);
        return;
      }
      const exec = execFor(tx);
      const id = row._id
        ? String(row._id).toLowerCase()
        : randomBytes(12).toString('hex');

      switch (name) {
        case 'refusals': {
          const table = pgTable(TABLES.refusals, schema);
          await exec.execute(
            pgSql`INSERT INTO ${table} (
                    id, idempotency_key, user_id, actor_id, actor_label, code,
                    source, created_at
                  ) VALUES (
                    ${id}, ${String(row.idempotency_key)},
                    ${String(row.user_id).toLowerCase()},
                    ${String(row.actor_id)}, ${String(row.actor_label)},
                    ${String(row.code)}, ${String(row.source)},
                    ${asIso(row.createdAt)}::timestamptz
                  )`,
          );
          return;
        }
        case 'releases': {
          const table = pgTable(TABLES.releases, schema);
          await exec.execute(
            pgSql`INSERT INTO ${table} (
                    id, idempotency_key, user_id, refusal_code, asked_by_id,
                    asked_by, released_by_id, released_by, reason, released_at
                  ) VALUES (
                    ${id}, ${String(row.idempotency_key)},
                    ${String(row.user_id).toLowerCase()},
                    ${String(row.refusal_code)}, ${String(row.asked_by_id)},
                    ${String(row.asked_by)}, ${String(row.released_by_id)},
                    ${String(row.released_by)}, ${String(row.reason)},
                    ${asIso(row.released_at)}::timestamptz
                  )`,
          );
          return;
        }
        case 'users': {
          const table = pgTable(TABLES.users, schema);
          await exec.execute(
            pgSql`INSERT INTO ${table} (
                    id, id_firebase, username, withdraw_lock_seq
                  ) VALUES (
                    ${id}, ${id},
                    ${typeof row.name === 'string' ? row.name : null},
                    ${typeof row.withdraw_lock_seq === 'number' ? row.withdraw_lock_seq : null}
                  )`,
          );
          return;
        }
        case 'conversions': {
          const table = pgTable(TABLES.conversions, schema);
          const convId =
            typeof row.conversion_id === 'number'
              ? row.conversion_id
              : nextConversionId++;
          await exec.execute(
            pgSql`INSERT INTO ${table} (
                    id, conversion_id, offer_id, offer_name, merchant_id,
                    user_id, reward_idempotency_key, conversion_status,
                    datetime_conversion, currency, sale_amount, payout
                  ) VALUES (
                    ${id}, ${convId}::bigint, ${1}::bigint,
                    ${'reward_conversion_quest'}, ${1}::bigint,
                    ${row.user_id ? String(row.user_id).toLowerCase() : null},
                    ${typeof row.reward_idempotency_key === 'string' ? row.reward_idempotency_key : null},
                    ${typeof row.status === 'string' ? row.status : 'approved'},
                    ${new Date().toISOString()}::timestamptz,
                    ${'THB'}, ${0}::numeric, ${0}::numeric
                  )`,
          );
          return;
        }
        case 'walletAdjustments': {
          const table = pgTable(TABLES.walletAdjustments, schema);
          await exec.execute(
            pgSql`INSERT INTO ${table} (
                    id, user_id, type, amount, reason, admin_id, admin_name,
                    idempotency_key, idempotency_effect_hash
                  ) VALUES (
                    ${id}, ${String(row.user_id).toLowerCase()}, ${'credit'},
                    ${100}::numeric, ${'reward'}, ${'admin-1'}, ${'Admin'},
                    ${String(row.idempotency_key)}, ${'hash'}
                  )`,
          );
          return;
        }
        case 'scheduledRewards': {
          const table = pgTable(TABLES.scheduledRewards, schema);
          await exec.execute(
            pgSql`INSERT INTO ${table} (
                    id, user_id, idempotency_key, idempotency_effect_hash,
                    reward_kind, reason, amount_minor, currency, pay_at, status,
                    admin_id, admin_name, attempts
                  ) VALUES (
                    ${id}, ${String(row.user_id).toLowerCase()},
                    ${String(row.idempotency_key)}, ${'hash'}, ${'prize'},
                    ${'reward'}, ${100}::numeric, ${'THB'},
                    ${new Date().toISOString()}::timestamptz, ${'scheduled'},
                    ${'admin-1'}, ${'Admin'}, ${0}::integer
                  )`,
          );
        }
      }
    },
    stored: async (name: RewardKeyReleaseStore) => {
      if (name === 'activity') return activityRows;
      if (name === 'users') {
        const res = await pool.query<{
          id: string;
          username: string | null;
          withdraw_lock_seq: string | number | null;
          updated_at: string | null;
        }>(
          `SELECT id, username, withdraw_lock_seq,
                  to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at
           FROM "${schema}".${TABLES.users}
           ORDER BY id`,
        );
        return res.rows.map((row) => ({
          _id: new Types.ObjectId(row.id),
          ...(row.username !== null ? { name: row.username } : {}),
          ...(row.withdraw_lock_seq !== null
            ? { withdraw_lock_seq: Number(row.withdraw_lock_seq) }
            : {}),
          ...(row.updated_at !== null
            ? { updatedAt: new Date(row.updated_at) }
            : {}),
        }));
      }
      if (name === 'releases') {
        const res = await pool.query<{
          id: string;
          idempotency_key: string;
          user_id: string;
          refusal_code: string;
          asked_by_id: string;
          asked_by: string;
          released_by_id: string;
          released_by: string;
          reason: string;
          released_at: string;
          created_at: string | null;
          updated_at: string | null;
        }>(
          `SELECT id, idempotency_key, user_id, refusal_code, asked_by_id,
                  asked_by, released_by_id, released_by, reason,
                  to_char(released_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS released_at,
                  to_char(created_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS created_at,
                  to_char(updated_at AT TIME ZONE 'UTC', '${UTC_FORMAT}') AS updated_at
           FROM "${schema}".${TABLES.releases}
           ORDER BY id`,
        );
        return res.rows.map((row) => ({
          _id: new Types.ObjectId(row.id),
          idempotency_key: row.idempotency_key,
          user_id: new Types.ObjectId(row.user_id),
          refusal_code: row.refusal_code,
          asked_by_id: row.asked_by_id,
          asked_by: row.asked_by,
          released_by_id: row.released_by_id,
          released_by: row.released_by,
          reason: row.reason,
          released_at: new Date(row.released_at),
          ...(row.created_at !== null
            ? { createdAt: new Date(row.created_at) }
            : {}),
          ...(row.updated_at !== null
            ? { updatedAt: new Date(row.updated_at) }
            : {}),
        }));
      }
      return [];
    },
    indexes: async (name: RewardKeyReleaseStore) => {
      if (name !== 'releases' && name !== 'scheduledRewards') return [];
      const tableName =
        name === 'releases' ? TABLES.releases : TABLES.scheduledRewards;
      const res = await pool.query<{ indexname: string; indexdef: string }>(
        `SELECT indexname, indexdef
         FROM pg_indexes
         WHERE schemaname = $1 AND tablename = $2
         ORDER BY indexname`,
        [schema, tableName],
      );
      return res.rows.map((row) => ({
        name: row.indexname,
        key: {},
        unique: row.indexdef.startsWith('CREATE UNIQUE INDEX'),
      }));
    },
  };
}

describePostgres(
  'PostgresRewardKeyReleaseAdapter release contract on PostgreSQL',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let brokenSchema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('rkrrun');
      brokenSchema = await server.createSchema('broken');
      pool = server.newPool();
      await applyAllMigrations(pool, schema);
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLES.refusals} AS
       SELECT (1 / 0)::text AS id, ''::text AS idempotency_key, ''::text AS user_id,
              ''::text AS actor_id, ''::text AS actor_label, ''::text AS code,
              ''::text AS source, now() AS created_at
       WHERE (1 / 0) = 0`,
      );
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLES.releases} AS
       SELECT (1 / 0)::text AS id, ''::text AS idempotency_key
       WHERE (1 / 0) = 0`,
      );
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLES.users} AS
       SELECT (1 / 0)::text AS id, 0::bigint AS withdraw_lock_seq, now() AS updated_at
       WHERE (1 / 0) = 0`,
      );
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLES.conversions} AS
       SELECT (1 / 0)::text AS id, ''::text AS reward_idempotency_key
       WHERE (1 / 0) = 0`,
      );
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLES.walletAdjustments} AS
       SELECT (1 / 0)::text AS id, ''::text AS idempotency_key
       WHERE (1 / 0) = 0`,
      );
      await pool.query(
        `CREATE VIEW "${brokenSchema}".${TABLES.scheduledRewards} AS
       SELECT (1 / 0)::text AS id, ''::text AS idempotency_key
       WHERE (1 / 0) = 0`,
      );
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeRewardKeyReleaseRunContract('PostgreSQL', () =>
      harness(pool, schema, brokenSchema),
    );

    it('serializes concurrent lockMember + insertRelease across two workers so only one wins and the loser rolls back', async () => {
      const h = harness(pool, schema, brokenSchema);
      await h.reset();
      const memberId = 'aaaaaaaaaaaaaaaaaaaaaaa1';
      await h.store('users', {
        _id: new Types.ObjectId(memberId),
        name: 'Member 1',
        withdraw_lock_seq: 4,
      });
      const txPort = h.transactions();
      const adapter = h.port();

      const attempt = (releaseId: string, approverId: string) =>
        txPort.run(async (tx) => {
          await adapter.lockMember(memberId, tx);
          await adapter.insertRelease(
            {
              id: releaseId,
              key: 'admin-reward:pg-race-1',
              userId: memberId,
              refusalCode: 'account_closed',
              askedById: 'admin-asker',
              askedBy: 'Admin Asker',
              releasedById: approverId,
              releasedBy: approverId,
              reason: 'Concurrent test',
              releasedAt: new Date('2026-11-04T05:00:00.000Z'),
            },
            tx,
          );
        });

      const outcomes = await Promise.allSettled([
        attempt('dddddddddddddddddddddd01', 'acct-1'),
        attempt('dddddddddddddddddddddd02', 'acct-2'),
      ]);

      const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
      const rejected = outcomes.filter(
        (o): o is PromiseRejectedResult => o.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0].reason as Error).name).toBe('DuplicateKeyError');

      const storedReleases = await h.stored('releases');
      expect(storedReleases).toHaveLength(1);
      const storedUsers = await h.stored('users');
      expect(storedUsers[0]?.withdraw_lock_seq).toBe(5);
    });

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (current.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonePool = server.newPool();
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeRewardKeyReleaseRunContract(`PostgreSQL, ${ZONE}`, () =>
        harness(zonePool, schema, brokenSchema),
      );
    });
  },
);
