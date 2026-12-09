import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeGoGoPassAccountLifecyclePortContract,
  type GoGoPassLifecycleContractHarness,
} from './gogopass-account-lifecycle.port.contract';
import { PostgresGoGoPassAccountLifecycleAdapter } from './gogopass-account-lifecycle.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[gogopass-account-lifecycle postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utc = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  throw new Error(`Expected ObjectId or 24-hex string, got ${String(value)}`);
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function jsonSafe(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Types.ObjectId) return value.toHexString().toLowerCase();
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = jsonSafe(v);
    }
    return out;
  }
  return value;
}

function parseHistory(raw: unknown): unknown {
  if (raw === null || raw === undefined) return undefined;
  const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(list)) return list;
  return list.map((item) => {
    if (item && typeof item === 'object') {
      const copy = { ...(item as Record<string, unknown>) };
      if (typeof copy.at === 'string') {
        copy.at = new Date(copy.at);
      }
      return copy;
    }
    return item;
  });
}

function createHarness(
  pool: Pool,
  schema: string,
  emptySchema: string,
): GoGoPassLifecycleContractHarness {
  const realExecutor = toPgExecutor(pool);
  const firstWriteFailsConnection: PgQueryExecutor = {
    query(stmt) {
      if (stmt.compile().text.includes('memberships')) {
        return Promise.reject(new Error('simulated membership write failure'));
      }
      return realExecutor.query(stmt);
    },
    queryOne(stmt) {
      if (stmt.compile().text.includes('memberships')) {
        return Promise.reject(new Error('simulated membership write failure'));
      }
      return realExecutor.queryOne(stmt);
    },
    execute(stmt) {
      if (stmt.compile().text.includes('memberships')) {
        return Promise.reject(new Error('simulated membership write failure'));
      }
      return realExecutor.execute(stmt);
    },
  };

  return {
    port() {
      return new PostgresGoGoPassAccountLifecycleAdapter(pool, schema);
    },
    firstWriteFailsPort() {
      return new PostgresGoGoPassAccountLifecycleAdapter(
        firstWriteFailsConnection,
        schema,
      );
    },
    brokenPort() {
      return new PostgresGoGoPassAccountLifecycleAdapter(pool, emptySchema);
    },
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".memberships, "${schema}".gogopass_enrollment_permits, "${schema}".gogopass_billing_events`,
      );
    },
    async storeMembership(row: Record<string, unknown>) {
      const id = new Types.ObjectId().toHexString();
      await pool.query(
        `INSERT INTO "${schema}".memberships (
           id, user_id, source, status, will_renew,
           provider_status, provider_app_user_id, provider_management_url,
           benefits_terminated_at, end_date, last_verified_at, stored_null_keys
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8,
           $9::timestamptz, $10::timestamptz, $11::timestamptz, $12::text[]
         )`,
        [
          id,
          row.user_id !== undefined && row.user_id !== null
            ? oidHex(row.user_id)
            : null,
          row.source ?? null,
          row.status ?? null,
          row.will_renew ?? null,
          row.provider_status ?? null,
          row.provider_app_user_id ?? null,
          row.provider_management_url ?? null,
          isoOrNull(row.benefits_terminated_at),
          isoOrNull(row.end_date),
          isoOrNull(row.last_verified_at),
          row.stored_null_keys ?? null,
        ],
      );
    },
    async storePermit(row: Record<string, unknown>) {
      const id = new Types.ObjectId().toHexString();
      const hasUser = row.user_id !== undefined && row.user_id !== null;
      await pool.query(
        `INSERT INTO "${schema}".gogopass_enrollment_permits (
           id, slot, status, user_id, user_id_kind, app_user_id,
           activated_at, purchase_started_at, reservation_attempt_id, reserved_until,
           reconciliation_history, extra_fields
         ) VALUES (
           $1, $2::numeric, $3, $4, $5, $6,
           $7::timestamptz, $8::timestamptz, $9, $10::timestamptz,
           $11::jsonb, $12::jsonb
         )`,
        [
          id,
          row.slot !== undefined && row.slot !== null ? String(row.slot) : null,
          row.status ?? null,
          hasUser ? oidHex(row.user_id) : null,
          hasUser ? 'objectid' : null,
          row.app_user_id ?? null,
          isoOrNull(row.activated_at),
          isoOrNull(row.purchase_started_at),
          row.reservation_attempt_id ?? null,
          isoOrNull(row.reserved_until),
          row.reconciliation_history !== undefined
            ? JSON.stringify(jsonSafe(row.reconciliation_history))
            : null,
          '{}',
        ],
      );
    },
    async storeBilling(row: Record<string, unknown>) {
      const id = new Types.ObjectId().toHexString();
      const hasUser = row.user_id !== undefined && row.user_id !== null;
      await pool.query(
        `INSERT INTO "${schema}".gogopass_billing_events (
           id, provider, event_id, user_id, app_user_id, price_minor
         ) VALUES (
           $1, $2, $3, $4, $5, $6::numeric
         )`,
        [
          id,
          row.provider ?? 'revenuecat',
          row.event_id,
          hasUser ? oidHex(row.user_id) : null,
          row.app_user_id ?? null,
          row.price_minor !== undefined && row.price_minor !== null
            ? String(row.price_minor)
            : null,
        ],
      );
    },
    async stored() {
      const membershipsRes = await pool.query<{
        id: string;
        user_id: string | null;
        source: string | null;
        status: string | null;
        will_renew: boolean | null;
        provider_status: string | null;
        provider_app_user_id: string | null;
        provider_management_url: string | null;
        benefits_terminated_at: string | null;
        end_date: string | null;
        last_verified_at: string | null;
      }>(
        `SELECT id, user_id, source, status, will_renew,
                provider_status, provider_app_user_id, provider_management_url,
                ${utc('benefits_terminated_at')}, ${utc('end_date')}, ${utc('last_verified_at')}
         FROM "${schema}".memberships
         ORDER BY id COLLATE "C" ASC`,
      );
      const permitsRes = await pool.query<{
        id: string;
        slot: string | null;
        status: string | null;
        user_id: string | null;
        app_user_id: string | null;
        activated_at: string | null;
        purchase_started_at: string | null;
        reservation_attempt_id: string | null;
        reserved_until: string | null;
        reconciliation_history: unknown;
      }>(
        `SELECT id, slot::text AS slot, status, user_id, app_user_id,
                ${utc('activated_at')}, ${utc('purchase_started_at')},
                reservation_attempt_id, ${utc('reserved_until')},
                reconciliation_history
         FROM "${schema}".gogopass_enrollment_permits
         ORDER BY id COLLATE "C" ASC`,
      );
      const billingRes = await pool.query<{
        id: string;
        event_id: string;
        user_id: string | null;
        app_user_id: string | null;
        price_minor: string | null;
      }>(
        `SELECT id, event_id, user_id, app_user_id, price_minor::text AS price_minor
         FROM "${schema}".gogopass_billing_events
         ORDER BY id COLLATE "C" ASC`,
      );

      const memberships = membershipsRes.rows.map((r) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(r.id),
        };
        if (r.user_id !== null) out.user_id = new Types.ObjectId(r.user_id);
        if (r.source !== null) out.source = r.source;
        if (r.status !== null) out.status = r.status;
        if (r.will_renew !== null) out.will_renew = r.will_renew;
        if (r.provider_status !== null) out.provider_status = r.provider_status;
        if (r.provider_app_user_id !== null) {
          out.provider_app_user_id = r.provider_app_user_id;
        }
        if (r.provider_management_url !== null) {
          out.provider_management_url = r.provider_management_url;
        }
        if (r.benefits_terminated_at !== null) {
          out.benefits_terminated_at = new Date(r.benefits_terminated_at);
        }
        if (r.end_date !== null) out.end_date = new Date(r.end_date);
        if (r.last_verified_at !== null) {
          out.last_verified_at = new Date(r.last_verified_at);
        }
        return out;
      });

      const permits = permitsRes.rows.map((r) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(r.id),
        };
        if (r.slot !== null) out.slot = Number(r.slot);
        if (r.status !== null) out.status = r.status;
        if (r.user_id !== null) out.user_id = new Types.ObjectId(r.user_id);
        if (r.app_user_id !== null) out.app_user_id = r.app_user_id;
        if (r.activated_at !== null) {
          out.activated_at = new Date(r.activated_at);
        }
        if (r.purchase_started_at !== null) {
          out.purchase_started_at = new Date(r.purchase_started_at);
        }
        if (r.reservation_attempt_id !== null) {
          out.reservation_attempt_id = r.reservation_attempt_id;
        }
        if (r.reserved_until !== null) {
          out.reserved_until = new Date(r.reserved_until);
        }
        const history = parseHistory(r.reconciliation_history);
        if (history !== undefined) out.reconciliation_history = history;
        return out;
      });

      const billing = billingRes.rows.map((r) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(r.id),
          event_id: r.event_id,
        };
        if (r.user_id !== null) out.user_id = new Types.ObjectId(r.user_id);
        if (r.app_user_id !== null) out.app_user_id = r.app_user_id;
        if (r.price_minor !== null) out.price_minor = Number(r.price_minor);
        return out;
      });

      return { memberships, permits, billing };
    },
  };
}

describePostgres(
  'PostgresGoGoPassAccountLifecycleAdapter on PostgreSQL (#6399)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let schema: string;
    let emptySchema: string;
    let pool: Pool;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('main');
      emptySchema = await server.createSchema('empty');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeGoGoPassAccountLifecyclePortContract('PostgreSQL', () =>
      createHarness(pool, schema, emptySchema),
    );

    it('refuses an invalid schema identifier', () => {
      expect(
        () =>
          new PostgresGoGoPassAccountLifecycleAdapter(
            {} as PgConnection,
            'bad"; DROP',
          ),
      ).toThrow(/schema/i);
    });

    describe('PostgreSQL-specific behavior and edge cases', () => {
      let h: GoGoPassLifecycleContractHarness;

      beforeEach(async () => {
        h = createHarness(pool, schema, emptySchema);
        await h.reset();
      });

      it('strips end_date and will_renew from memberships.stored_null_keys without violating CHECKs', async () => {
        const member = new Types.ObjectId('639906000000000000000001');
        const now = new Date('2026-11-16T05:00:00.000Z');
        await h.storeMembership({
          user_id: member,
          source: 'revenuecat',
          status: 'active',
          will_renew: null,
          end_date: null,
          stored_null_keys: ['end_date', 'will_renew', 'provider_store'],
        });

        await h.port().prepareAnonymization(member, now, 'rc-1');

        const res = await pool.query<{
          status: string;
          will_renew: boolean;
          stored_null_keys: string[] | null;
        }>(
          `SELECT status, will_renew, stored_null_keys
           FROM "${schema}".memberships
           WHERE user_id = $1`,
          [member.toHexString()],
        );
        expect(res.rows).toEqual([
          {
            status: 'expired',
            will_renew: false,
            stored_null_keys: ['provider_store'],
          },
        ]);
      });

      it('treats json null reconciliation_history on purchase_started permits as empty array before append', async () => {
        const member = new Types.ObjectId('639906000000000000000001');
        const now = new Date('2026-11-16T05:00:00.000Z');
        await h.storePermit({
          slot: 1,
          status: 'purchase_started',
          user_id: member,
          app_user_id: 'rc-1',
          reconciliation_history: null,
        });

        await h.port().prepareAnonymization(member, now, 'rc-1');

        const stored = await h.stored();
        expect(stored.permits).toEqual([
          expect.objectContaining({
            slot: 1,
            status: 'available',
            reconciliation_history: [
              { action: 'released_on_account_purge', at: now },
            ],
          }),
        ]);
      });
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
        zonePool = server.newPool(4);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeGoGoPassAccountLifecyclePortContract(`PostgreSQL, ${ZONE}`, () =>
        createHarness(zonePool, schema, emptySchema),
      );
    });
  },
);
