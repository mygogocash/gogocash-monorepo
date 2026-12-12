import { Types } from 'mongoose';
import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgDirectExecutorOf,
  pgSql,
  pgTable,
} from 'src/data-access/postgres/pg-sql';
import {
  PostgresTransactionAdapter,
  postgresExecutorOf,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { newObjectIdHex } from '../admin-b2-pg.helpers';
import { memberMergePointer } from './member-merge-facts';
import {
  describeMemberMergeWritePortContract,
  type MemberMergeWriteContractHarness,
  type MemberMergeWriteStoreKind,
} from './member-merge-write.port.contract';
import { PostgresMemberMergeWriteAdapter } from './member-merge-write.postgres.adapter';

type Row = Record<string, unknown>;

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function withSessionTimeZone<T>(
  pool: Pool,
  timeZone: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`SET TIME ZONE '${timeZone}'`);
    return await fn(client);
  } finally {
    await client.query('SET TIME ZONE DEFAULT');
    client.release();
  }
}

function asHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  return String(value).toLowerCase();
}

function refKind(value: unknown): {
  hex: string;
  kind: 'objectid' | 'string';
  raw: string;
} {
  if (value instanceof Types.ObjectId) {
    const hex = value.toHexString().toLowerCase();
    return { hex, kind: 'objectid', raw: JSON.stringify(hex) };
  }
  const str = String(value);
  return { hex: str.toLowerCase(), kind: 'string', raw: JSON.stringify(str) };
}

describePostgres('PostgresMemberMergeWriteAdapter (PostgreSQL 19)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema = '';
  let brokenSchema = '';
  let rowSeq = 0;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('membermergewritemain');
    brokenSchema = await server.createSchema('membermergewritebroken');
    pool = server.newPool(8);
    await applyAllMigrations(pool, schema);
    await pool.query(`
      DROP INDEX IF EXISTS
        "${schema}".mobile_1,
        "${schema}".email_1,
        "${schema}".uniq_membership_user_id
    `);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".member_merges AS
      SELECT NULL::text AS id, NULL::text AS merge_id, NULL::text AS status,
             NULL::text AS kept_user_id, NULL::text AS closed_user_id,
             NULL::text AS merged_by_id, NULL::text AS merged_by_label,
             NULL::text AS reason, NULL::jsonb AS pictures,
             NULL::timestamptz AS started_at, NULL::timestamptz AS merged_at,
             NULL::jsonb AS moved, NULL::jsonb AS result, NULL::jsonb AS audit,
             NULL::jsonb AS moved_ids, NULL::jsonb AS removed_ids,
             NULL::text[] AS moved_ids_truncated, NULL::boolean AS late_sweep_due,
             NULL::timestamptz AS late_sweep_lease_until,
             NULL::text AS late_sweep_lease_token,
             NULL::integer AS late_sweep_attempts, NULL::integer AS late_sweep_moved,
             NULL::text AS late_sweep_last_error,
             NULL::timestamptz AS late_sweep_cleared_at,
             NULL::timestamptz AS created_at, NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".users AS
      SELECT NULL::text AS id, NULL::text AS username, NULL::text AS market,
             NULL::boolean AS wallet_frozen, NULL::boolean AS disabled,
             NULL::timestamptz AS anonymized_at,
             NULL::timestamptz AS deletion_requested_at,
             NULL::timestamptz AS deletion_scheduled_for,
             NULL::text AS merged_into_user_id, NULL::text[] AS merged_account_ids,
             NULL::jsonb AS merged_into_user_id_raw, NULL::text AS referred_by,
             NULL::bigint AS withdraw_lock_seq,
             NULL::bigint AS quest_task_award_lock_seq,
             NULL::bigint AS session_version,
             NULL::timestamptz AS sessions_revoked_at,
             NULL::text AS mycashback_linked_ids_kind,
             NULL::text[] AS stored_null_keys,
             NULL::timestamptz AS updated_at
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".user_mycashback_links AS
      SELECT NULL::text AS user_id, NULL::integer AS array_index,
             NULL::text AS mycashback_id
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".withdraws AS
      SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS user_id_kind,
             NULL::jsonb AS user_id_raw, NULL::text AS status, NULL::text AS status_kind
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;

      CREATE VIEW "${brokenSchema}".memberships AS
      SELECT NULL::text AS id, NULL::text AS user_id, NULL::text AS source,
             NULL::text AS status, NULL::timestamptz AS end_date,
             NULL::text AS tier_id, NULL::text AS provider_entitlement_id,
             NULL::text AS provider_environment, NULL::text AS provider_status,
             NULL::text AS provider_store, NULL::boolean AS will_renew,
             NULL::text[] AS stored_null_keys, NULL::jsonb AS extra
      FROM (VALUES (1)) AS v(n)
      WHERE v.n / (v.n - 1) = 1;
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  const makeHarness = (
    txKind: 'postgres' | 'direct',
  ): MemberMergeWriteContractHarness => {
    const txAdapter =
      txKind === 'direct'
        ? new DirectPgTransactionAdapter(pool)
        : new PostgresTransactionAdapter(pool);

    const insertRow = async (
      exec: { query: (stmt: ReturnType<typeof pgSql>) => Promise<unknown> },
      kind: MemberMergeWriteStoreKind,
      row: Row,
    ) => {
      rowSeq += 1;
      const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
      if (kind === 'users') {
        const idHex = asHex(row._id);
        const nulls: string[] = [];
        for (const k of [
          'username',
          'email',
          'market',
          'wallet_frozen',
          'disabled',
          'anonymized_at',
          'deletion_requested_at',
          'deletion_scheduled_for',
          'merged_into_user_id',
        ]) {
          if (has(k) && row[k] === null) nulls.push(k);
        }
        const linked = Array.isArray(row.mycashback_linked_ids)
          ? (row.mycashback_linked_ids as unknown[])
          : [];
        const linkedKind = !has('mycashback_linked_ids')
          ? 'absent'
          : row.mycashback_linked_ids === null
            ? 'null'
            : linked.length === 0
              ? 'empty_array'
              : 'objectid_array';
        const mergedAccounts = Array.isArray(row.merged_account_ids)
          ? (row.merged_account_ids as unknown[]).map(asHex)
          : null;
        // A pointer that is not an account id is kept raw, as the copy from
        // MongoDB stores it.
        const pointer = row.merged_into_user_id;
        const pointerHex =
          pointer instanceof Types.ObjectId ||
          (typeof pointer === 'string' && /^[0-9a-f]{24}$/i.test(pointer))
            ? asHex(pointer)
            : null;
        const pointerRaw =
          pointer === null || pointer === undefined || pointerHex !== null
            ? null
            : JSON.stringify(pointer);
        const referredBy =
          row.referred_by instanceof Types.ObjectId
            ? row.referred_by.toHexString()
            : typeof row.referred_by === 'string'
              ? row.referred_by
              : null;

        await exec.query(pgSql`
          INSERT INTO ${pgTable('users', schema)} (
            id, id_firebase, username, email, market,
            wallet_frozen, disabled, anonymized_at, deletion_requested_at,
            deletion_scheduled_for, merged_into_user_id, merged_into_user_id_raw,
            merged_account_ids, referred_by,
            credit_score, withdraw_lock_seq, quest_task_award_lock_seq,
            session_version, sessions_revoked_at, mycashback_linked_ids_kind,
            stored_null_keys
          ) VALUES (
            ${idHex},
            ${String(row.id_firebase ?? `fb-${idHex}`)},
            ${row.username ?? null},
            ${row.email ?? null},
            ${row.market ?? null},
            ${row.wallet_frozen ?? null},
            ${row.disabled ?? null},
            ${row.anonymized_at instanceof Date ? row.anonymized_at.toISOString() : null}::timestamptz,
            ${row.deletion_requested_at instanceof Date ? row.deletion_requested_at.toISOString() : null}::timestamptz,
            ${row.deletion_scheduled_for instanceof Date ? row.deletion_scheduled_for.toISOString() : null}::timestamptz,
            ${pointerHex},
            ${pointerRaw}::jsonb,
            ${mergedAccounts}::text[],
            ${referredBy},
            ${row.credit_score ?? null},
            ${row.withdraw_lock_seq ?? null},
            ${row.quest_task_award_lock_seq ?? null},
            ${row.session_version ?? null},
            ${row.sessions_revoked_at instanceof Date ? row.sessions_revoked_at.toISOString() : null}::timestamptz,
            ${linkedKind},
            ${nulls.length > 0 ? nulls : null}::text[]
          )
        `);
        for (let i = 0; i < linked.length; i += 1) {
          await exec.query(pgSql`
            INSERT INTO ${pgTable('user_mycashback_links', schema)} (
              user_id, array_index, mycashback_id
            ) VALUES (${idHex}, ${i}, ${asHex(linked[i])})
          `);
        }
      } else if (kind === 'merges') {
        const idHex = asHex(row._id ?? newObjectIdHex());
        await exec.query(pgSql`
          INSERT INTO ${pgTable('member_merges', schema)} (
            id, merge_id, status, kept_user_id, closed_user_id,
            merged_by_id, merged_by_label, reason, pictures, started_at,
            merged_at, moved, result, audit, moved_ids, removed_ids,
            moved_ids_truncated, late_sweep_due
          ) VALUES (
            ${idHex},
            ${String(row.merge_id)},
            ${String(row.status)},
            ${asHex(row.kept_user_id)},
            ${asHex(row.closed_user_id)},
            ${String(row.merged_by_id)},
            ${String(row.merged_by_label)},
            ${String(row.reason)},
            ${row.pictures !== undefined ? JSON.stringify(row.pictures) : null}::jsonb,
            ${(row.started_at as Date).toISOString()}::timestamptz,
            ${row.merged_at instanceof Date ? row.merged_at.toISOString() : null}::timestamptz,
            ${JSON.stringify(row.moved)}::jsonb,
            ${row.result !== undefined ? JSON.stringify(row.result) : null}::jsonb,
            ${row.audit !== undefined ? JSON.stringify(row.audit) : null}::jsonb,
            ${row.moved_ids !== undefined ? JSON.stringify(row.moved_ids) : null}::jsonb,
            ${row.removed_ids !== undefined ? JSON.stringify(row.removed_ids) : null}::jsonb,
            ${Array.isArray(row.moved_ids_truncated) ? (row.moved_ids_truncated as string[]) : null}::text[],
            ${row.late_sweep_due ?? null}
          )
        `);
      } else if (kind === 'withdraws') {
        const uid = refKind(row.user_id);
        await exec.query(pgSql`
          INSERT INTO ${pgTable('withdraws', schema)} (
            id, amount_total, amount_net, percent_fee, status, status_kind,
            method, user_id, user_id_kind, user_id_raw, conversion_id, currency
          ) VALUES (
            ${asHex(row._id ?? newObjectIdHex())},
            ${Number(row.amount_minor ?? 1)},
            ${Number(row.amount_minor ?? 1)},
            0,
            ${String(row.status ?? 'pending')},
            'string',
            'bank_transfer',
            ${uid.hex},
            ${uid.kind},
            ${uid.raw}::jsonb,
            ARRAY[1]::bigint[],
            'THB'
          )
        `);
      } else if (kind === 'memberships') {
        await exec.query(pgSql`
          INSERT INTO ${pgTable('memberships', schema)} (
            id, user_id, source, status, end_date, tier_id,
            provider_entitlement_id, provider_environment,
            provider_status, provider_store, will_renew
          ) VALUES (
            ${asHex(row._id ?? newObjectIdHex())},
            ${asHex(row.user_id)},
            ${row.source ?? null},
            ${row.status ?? null},
            ${row.end_date instanceof Date ? row.end_date.toISOString() : null}::timestamptz,
            ${row.tier_id ? asHex(row.tier_id) : null},
            ${row.provider_entitlement_id ?? null},
            ${row.provider_environment ?? null},
            ${row.provider_status ?? null},
            ${row.provider_store ?? null},
            ${row.will_renew ?? null}
          )
        `);
      }
    };

    const brokenTxAdapter = new PostgresTransactionAdapter(pool);

    return {
      supportsBsonMixedMembershipIds: false,
      port: () => new PostgresMemberMergeWriteAdapter(pool, schema),
      transactions: () => txAdapter,
      broken: () => ({
        port: new PostgresMemberMergeWriteAdapter(pool, brokenSchema),
        transactions: brokenTxAdapter,
      }),
      reset: async () => {
        rowSeq = 0;
        await pool.query(
          `TRUNCATE "${schema}".member_merges, "${schema}".memberships, "${schema}".withdraws, "${schema}".users RESTART IDENTITY CASCADE`,
        );
        await pool.query(
          `DROP INDEX IF EXISTS "${schema}".uniq_member_merges_merge_id`,
        );
      },
      store: async (kind, ...rows) => {
        for (const row of rows) {
          await insertRow(
            {
              query: (stmt) => {
                const { text, values } = stmt.compile();
                return pool.query(text, values);
              },
            },
            kind,
            row,
          );
        }
      },
      storeIn: async (tx: TransactionToken, kind, row) => {
        const exec =
          txKind === 'direct' ? pgDirectExecutorOf(tx) : postgresExecutorOf(tx);
        await insertRow(exec, kind, row);
      },
      stored: async (kind) => {
        if (kind === 'users') {
          const { rows } = await pool.query<Record<string, unknown>>(
            `SELECT * FROM "${schema}".users ORDER BY seq ASC NULLS LAST, id ASC`,
          );
          const { rows: links } = await pool.query<{
            user_id: string;
            mycashback_id: string;
          }>(
            `SELECT user_id, mycashback_id FROM "${schema}".user_mycashback_links ORDER BY user_id, array_index ASC`,
          );
          const linksByUser = new Map<string, Types.ObjectId[]>();
          for (const l of links) {
            const arr = linksByUser.get(l.user_id) ?? [];
            arr.push(new Types.ObjectId(l.mycashback_id));
            linksByUser.set(l.user_id, arr);
          }
          return rows.map((row) => {
            const nulls = (row.stored_null_keys as string[] | null) ?? [];
            const out: Row = {
              _id: new Types.ObjectId(String(row.id)),
            };
            const setField = (
              k: string,
              val: unknown,
              map?: (v: unknown) => unknown,
            ) => {
              if (val !== null && val !== undefined) {
                out[k] = map ? map(val) : val;
              } else if (nulls.includes(k)) {
                out[k] = null;
              }
            };
            setField('username', row.username);
            setField('email', row.email);
            setField('market', row.market);
            setField('wallet_frozen', row.wallet_frozen);
            setField('disabled', row.disabled);
            setField('anonymized_at', row.anonymized_at);
            setField('deletion_requested_at', row.deletion_requested_at);
            setField('deletion_scheduled_for', row.deletion_scheduled_for);
            setField(
              'merged_into_user_id',
              row.merged_into_user_id,
              (v) => new Types.ObjectId(String(v)),
            );
            if (
              row.merged_into_user_id_raw !== null &&
              row.merged_into_user_id_raw !== undefined
            ) {
              out.merged_into_user_id = row.merged_into_user_id_raw;
            }
            setField('referred_by', row.referred_by);
            const userLinks = linksByUser.get(String(row.id)) ?? [];
            if (userLinks.length > 0) {
              out.mycashback_linked_ids = userLinks;
            } else if (row.mycashback_linked_ids_kind !== 'absent') {
              out.mycashback_linked_ids = [];
            }
            if (Array.isArray(row.merged_account_ids)) {
              out.merged_account_ids = (row.merged_account_ids as string[]).map(
                (v) => new Types.ObjectId(v),
              );
            }
            setField('credit_score', row.credit_score, (v) => Number(v));
            setField('withdraw_lock_seq', row.withdraw_lock_seq, (v) =>
              Number(v),
            );
            setField(
              'quest_task_award_lock_seq',
              row.quest_task_award_lock_seq,
              (v) => Number(v),
            );
            setField('session_version', row.session_version, (v) => Number(v));
            setField('sessions_revoked_at', row.sessions_revoked_at);
            return out;
          });
        }
        if (kind === 'merges') {
          const { rows } = await pool.query<Record<string, unknown>>(
            `SELECT * FROM "${schema}".member_merges ORDER BY created_at ASC NULLS LAST, id ASC`,
          );
          return rows.map((row) => {
            const out: Row = {
              _id: new Types.ObjectId(String(row.id)),
              merge_id: row.merge_id,
              status: row.status,
              kept_user_id: new Types.ObjectId(String(row.kept_user_id)),
              closed_user_id: new Types.ObjectId(String(row.closed_user_id)),
              merged_by_id: row.merged_by_id,
              merged_by_label: row.merged_by_label,
              reason: row.reason,
              started_at: row.started_at,
              moved: row.moved,
            };
            if (row.pictures !== null) out.pictures = row.pictures;
            if (row.merged_at !== null) out.merged_at = row.merged_at;
            if (row.result !== null) out.result = row.result;
            if (row.audit !== null) out.audit = row.audit;
            if (row.moved_ids !== null) out.moved_ids = row.moved_ids;
            if (row.removed_ids !== null) out.removed_ids = row.removed_ids;
            if (row.moved_ids_truncated !== null) {
              out.moved_ids_truncated = row.moved_ids_truncated;
            }
            if (row.late_sweep_due !== null) {
              out.late_sweep_due = row.late_sweep_due;
            }
            return out;
          });
        }
        const { rows } = await pool.query<Record<string, unknown>>(
          `SELECT * FROM "${schema}"."${kind}" ORDER BY id ASC`,
        );
        return rows;
      },
    };
  };

  describeMemberMergeWritePortContract(
    'Postgres (PostgresTransactionAdapter)',
    () => makeHarness('postgres'),
  );

  describeZones(
    'PostgresMemberMergeWriteAdapter DirectPgTransactionAdapter + America/New_York TZ',
    () => {
      it('commits merge write sequence under DirectPgTransactionAdapter + America/New_York TZ', async () => {
        const h = makeHarness('direct');
        await h.reset();
        await h.port().ensureRecordIndexes();
        const kept = new Types.ObjectId('6405b50100000000000000a1');
        const closed = new Types.ObjectId('6405b50100000000000000a2');
        const now = new Date('2026-12-05T08:00:00.000Z');
        await h.store(
          'users',
          { _id: kept, username: 'Kept', market: 'TH', session_version: 1 },
          { _id: closed, username: 'Closed', market: 'TH', session_version: 2 },
        );

        await withSessionTimeZone(pool, 'America/New_York', async (client) => {
          const directTx = new DirectPgTransactionAdapter(pool);
          const adapter = new PostgresMemberMergeWriteAdapter(client, schema);
          const recordId = await directTx.run(async (tx) => {
            const id = await adapter.claimRecord(tx, {
              mergeId: 'tz-merge-1',
              keptId: kept.toHexString(),
              closedId: closed.toHexString(),
              mergedById: 'admin-1',
              mergedByLabel: 'admin@example.invalid',
              reason: 'tz parity',
              pictures: [],
              startedAt: now,
              moved: { points: 0 } as never,
            });
            await adapter.lockMember(tx, kept.toHexString());
            await adapter.pointClosedAtKept(
              tx,
              kept.toHexString(),
              closed.toHexString(),
              now,
            );
            await adapter.listClosedOnKept(
              tx,
              kept.toHexString(),
              closed.toHexString(),
            );
            await adapter.finishRecord(tx, id, {
              mergedAt: now,
              moved: { points: 1 } as never,
              result: {
                mergeId: 'tz-merge-1',
                mergedAt: now.toISOString(),
                keptUserId: kept.toHexString(),
                closedUserId: closed.toHexString(),
              } as never,
              audit: {
                conversionHashesLeft: 0,
                moved: {},
                left: {},
                removed: {},
              },
              movedIds: {},
              removedIds: {},
              movedIdsTruncated: [],
            });
            return id;
          });
          const rec = await adapter.findRecord('tz-merge-1');
          expect(String(rec?._id)).toBe(recordId);
          expect(rec?.merged_at?.toISOString()).toBe(now.toISOString());
        });
      });
    },
  );

  describe('a JSON null in merged_into_user_id_raw (#9101)', () => {
    // A JSON null reads back as JavaScript null, so the lock's row mapping
    // cannot tell it from no pointer. The pointer write's SQL filter must
    // read it the same way, or the lock would call the member clear and the
    // write would then refuse it as already merged. The contract's rows
    // cannot hold a JSON null in the raw column, so it is set here directly.
    it('reads as no pointer: lockMember answers the member as not merged, and pointClosedAtKept points it', async () => {
      const h = makeHarness('postgres');
      await h.reset();
      const kept = new Types.ObjectId('6405b50100000000000000b1');
      const closed = new Types.ObjectId('6405b50100000000000000b2');
      const now = new Date('2026-12-05T08:00:00.000Z');
      await h.store(
        'users',
        { _id: kept, username: 'Kept', market: 'TH', session_version: 1 },
        { _id: closed, username: 'Closed', market: 'TH', session_version: 2 },
      );
      await pool.query(
        `UPDATE "${schema}".users
         SET merged_into_user_id_raw = 'null'::jsonb
         WHERE id = ANY($1::text[])`,
        [[kept.toHexString(), closed.toHexString()]],
      );

      const answers = await h.transactions().run(async (tx) => {
        const keptRow = await h.port().lockMember(tx, kept.toHexString());
        const closedRow = await h.port().lockMember(tx, closed.toHexString());
        const pointed = await h
          .port()
          .pointClosedAtKept(tx, kept.toHexString(), closed.toHexString(), now);
        return { keptRow, closedRow, pointed };
      });

      expect(memberMergePointer(answers.keptRow?.merged_into_user_id)).toEqual({
        merged: false,
      });
      expect(
        memberMergePointer(answers.closedRow?.merged_into_user_id),
      ).toEqual({ merged: false });
      expect(answers.pointed).toBe('pointed');
      const { rows } = await pool.query<{ merged_into_user_id: string | null }>(
        `SELECT merged_into_user_id FROM "${schema}".users WHERE id = $1`,
        [closed.toHexString()],
      );
      expect(rows).toEqual([{ merged_into_user_id: kept.toHexString() }]);
    });
  });
});
