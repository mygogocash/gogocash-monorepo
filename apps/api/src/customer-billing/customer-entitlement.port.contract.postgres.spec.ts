import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeCustomerEntitlementPortContract,
  type CustomerEntitlementContractHarness,
  type EntitlementCollection,
} from './customer-entitlement.port.contract';
import { PostgresCustomerEntitlementAdapter } from './customer-entitlement.postgres.adapter';
import { describeCustomerEntitlementRaces } from './customer-entitlement.races';

jest.mock('node:crypto', () => {
  const actual =
    jest.requireActual<typeof import('node:crypto')>('node:crypto');
  return {
    ...actual,
    randomUUID: () =>
      (
        globalThis as unknown as { __entitlementRaceUuids?: string[] }
      ).__entitlementRaceUuids?.shift() ?? actual.randomUUID(),
  };
});

/**
 * PostgreSQL 19 contract & race spec for `CustomerEntitlementPort` against
 * `0005_core_users.sql`, `0021_memberships.sql`, `0030_quests.sql`, and
 * `0042_gogopass_billing.sql`.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[customer-entitlement postgres spec] skipped: ${skipReason}`);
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
  if (value instanceof Types.ObjectId) return value.toHexString();
  return String(value).toLowerCase();
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function reviveDatesInHistory(
  entry: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...entry };
  if (typeof out.at === 'string') out.at = new Date(out.at);
  if (typeof out.eligible_after === 'string') {
    out.eligible_after = new Date(out.eligible_after);
  }
  return out;
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".users AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS revenuecat_app_user_id,
           ((1 / 0) = 0) AS disabled,
           now() AS deletion_requested_at,
           now() AS anonymized_at,
           (1 / 0)::text AS membership_tier,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".membership_tiers AS
    SELECT (1 / 0)::text AS id,
           ((1 / 0) = 0) AS is_active
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".memberships AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS tier_id,
           now() AS tier_assignment_started_at,
           (1 / 0)::text AS status,
           now() AS start_date,
           now() AS end_date,
           now() AS cancelled_at,
           (1 / 0)::text AS cancellation_reason,
           (1 / 0)::text AS source,
           (1 / 0)::text AS provider_app_user_id,
           (1 / 0)::text AS provider_entitlement_id,
           (1 / 0)::text AS provider_product_id,
           (1 / 0)::text AS provider_store,
           (1 / 0)::text AS provider_management_url,
           (1 / 0)::text AS provider_environment,
           (1 / 0)::text AS provider_status,
           ((1 / 0) = 0) AS will_renew,
           now() AS original_purchase_at,
           now() AS last_verified_at,
           now() AS provider_observed_at,
           now() AS benefits_terminated_at,
           '[]'::jsonb AS provider_entitlement_periods,
           (1 / 0)::text AS provider_snapshot_sha256,
           ARRAY[]::text[] AS stored_null_keys,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".gogopass_enrollment_permits AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::numeric AS slot,
           (1 / 0)::text AS status,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           (1 / 0)::text AS app_user_id,
           now() AS reserved_until,
           (1 / 0)::text AS reservation_attempt_id,
           now() AS activated_at,
           now() AS purchase_started_at,
           (1 / 0)::numeric AS provider_inactive_observations,
           now() AS last_provider_inactive_at,
           false AS last_provider_inactive_at_is_null,
           (1 / 0)::text AS last_provider_status,
           '[]'::jsonb AS reconciliation_history,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".quests AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS publication_status,
           (1 / 0)::text AS status,
           now() AS end_date,
           (1 / 0)::text AS reward_model,
           (1 / 0)::text AS provisional_scoring_state,
           '[]'::jsonb AS tasks
    WHERE (1 / 0) = 0;
  `);
}

function harness(
  getPool: () => Pool,
  getSchema: () => string,
  getBrokenSchema: () => string,
): CustomerEntitlementContractHarness {
  const order: Record<EntitlementCollection, string[]> = {
    users: [],
    membershiptiers: [],
    memberships: [],
    gogopass_enrollment_permits: [],
    quests: [],
  };

  function sortByInsertionOrder<T extends { _id: Types.ObjectId }>(
    collection: EntitlementCollection,
    rows: T[],
  ): T[] {
    const seq = order[collection];
    return [...rows].sort((a, b) => {
      const ia = seq.indexOf(a._id.toHexString());
      const ib = seq.indexOf(b._id.toHexString());
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a._id.toHexString().localeCompare(b._id.toHexString());
    });
  }

  return {
    port: () => new PostgresCustomerEntitlementAdapter(getPool(), getSchema()),
    brokenPort: () =>
      new PostgresCustomerEntitlementAdapter(getPool(), getBrokenSchema()),
    reset: async () => {
      for (const k of Object.keys(order) as EntitlementCollection[]) {
        order[k].length = 0;
      }
      await getPool().query(
        `TRUNCATE
           "${getSchema()}".user_mycashback_links,
           "${getSchema()}".users,
           "${getSchema()}".membership_tiers,
           "${getSchema()}".memberships,
           "${getSchema()}".gogopass_enrollment_permits,
           "${getSchema()}".quests`,
      );
    },
    store: async (collection, ...rows) => {
      const pool = getPool();
      const schema = getSchema();
      for (const row of rows) {
        const id = row._id
          ? oidHex(row._id)
          : new Types.ObjectId().toHexString();
        order[collection].push(id);
        if (collection === 'users') {
          await pool.query(
            `INSERT INTO "${schema}".users (
               id, id_firebase, email, revenuecat_app_user_id,
               disabled, deletion_requested_at, anonymized_at, membership_tier
             ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8)`,
            [
              id,
              row.id_firebase ?? `fb-${id}`,
              row.email ?? null,
              row.revenuecat_app_user_id ?? null,
              row.disabled ?? null,
              isoOrNull(row.deletion_requested_at),
              isoOrNull(row.anonymized_at),
              row.membership_tier ?? null,
            ],
          );
        } else if (collection === 'membershiptiers') {
          await pool.query(
            `INSERT INTO "${schema}".membership_tiers (
               id, name, is_active, extra
             ) VALUES ($1, $2, $3, $4::jsonb)`,
            [
              id,
              row.name ?? null,
              row.is_active ?? null,
              row.code ? JSON.stringify({ code: row.code }) : null,
            ],
          );
        } else if (collection === 'memberships') {
          const periods = Array.isArray(row.provider_entitlement_periods)
            ? JSON.stringify(
                row.provider_entitlement_periods.map(
                  (p: Record<string, unknown>) => ({
                    ...p,
                    start_date: isoOrNull(p.start_date),
                    end_date: isoOrNull(p.end_date),
                    tier_id: oidHex(p.tier_id),
                  }),
                ),
              )
            : null;
          await pool.query(
            `INSERT INTO "${schema}".memberships (
               id, user_id, tier_id, tier_assignment_started_at, status,
               start_date, end_date, cancelled_at, cancellation_reason, source,
               provider_app_user_id, provider_entitlement_id, provider_product_id,
               provider_store, provider_management_url, provider_environment,
               provider_status, will_renew, original_purchase_at, last_verified_at,
               provider_observed_at, benefits_terminated_at,
               provider_entitlement_periods, provider_snapshot_sha256
             ) VALUES (
               $1, $2, $3, $4::timestamptz, $5,
               $6::timestamptz, $7::timestamptz, $8::timestamptz, $9, $10,
               $11, $12, $13,
               $14, $15, $16,
               $17, $18, $19::timestamptz, $20::timestamptz,
               $21::timestamptz, $22::timestamptz,
               $23::jsonb, $24
             )`,
            [
              id,
              row.user_id ? oidHex(row.user_id) : null,
              row.tier_id ? oidHex(row.tier_id) : null,
              isoOrNull(row.tier_assignment_started_at),
              row.status ?? null,
              isoOrNull(row.start_date),
              isoOrNull(row.end_date),
              isoOrNull(row.cancelled_at),
              row.cancellation_reason ?? null,
              row.source ?? null,
              row.provider_app_user_id ?? null,
              row.provider_entitlement_id ?? null,
              row.provider_product_id ?? null,
              row.provider_store ?? null,
              row.provider_management_url ?? null,
              row.provider_environment ?? null,
              row.provider_status ?? null,
              row.will_renew ?? null,
              isoOrNull(row.original_purchase_at),
              isoOrNull(row.last_verified_at),
              isoOrNull(row.provider_observed_at),
              isoOrNull(row.benefits_terminated_at),
              periods,
              row.provider_snapshot_sha256 ?? null,
            ],
          );
        } else if (collection === 'gogopass_enrollment_permits') {
          const hasNullInactive =
            Object.prototype.hasOwnProperty.call(
              row,
              'last_provider_inactive_at',
            ) && row.last_provider_inactive_at === null;
          const hasUserId = row.user_id !== undefined && row.user_id !== null;
          const history =
            row.reconciliation_history === undefined
              ? null
              : JSON.stringify(row.reconciliation_history);
          await pool.query(
            `INSERT INTO "${schema}".gogopass_enrollment_permits (
               id, slot, status, user_id, user_id_kind, app_user_id,
               reserved_until, reservation_attempt_id, activated_at,
               purchase_started_at, provider_inactive_observations,
               last_provider_inactive_at, last_provider_inactive_at_is_null,
               last_provider_status, reconciliation_history
             ) VALUES (
               $1, $2::numeric, $3, $4, $5, $6,
               $7::timestamptz, $8, $9::timestamptz,
               $10::timestamptz, $11::numeric,
               $12::timestamptz, $13,
               $14, $15::jsonb
             )`,
            [
              id,
              row.slot === undefined || row.slot === null
                ? null
                : String(row.slot),
              row.status ?? null,
              hasUserId ? oidHex(row.user_id) : null,
              hasUserId ? 'objectid' : null,
              row.app_user_id ?? null,
              isoOrNull(row.reserved_until),
              row.reservation_attempt_id ?? null,
              isoOrNull(row.activated_at),
              isoOrNull(row.purchase_started_at),
              row.provider_inactive_observations === undefined ||
              row.provider_inactive_observations === null
                ? null
                : String(row.provider_inactive_observations),
              isoOrNull(row.last_provider_inactive_at),
              hasNullInactive ? true : null,
              row.last_provider_status ?? null,
              history,
            ],
          );
        } else if (collection === 'quests') {
          const provisional = row.provisional_scoring as
            { state?: string } | undefined;
          await pool.query(
            `INSERT INTO "${schema}".quests (
               id, name, publication_status, status, end_date, reward_model,
               provisional_scoring_state, tasks
             ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6, $7, $8::jsonb)`,
            [
              id,
              row.title ?? row.name ?? null,
              row.publication_status ?? null,
              row.status ?? null,
              isoOrNull(row.end_date),
              row.reward_model ?? null,
              provisional?.state ?? null,
              row.tasks === undefined ? null : JSON.stringify(row.tasks),
            ],
          );
        }
      }
    },
    rows: async (collection) => {
      const pool = getPool();
      const schema = getSchema();
      if (collection === 'users') {
        const res = await pool.query(
          `SELECT id, email, revenuecat_app_user_id, disabled,
                  ${utc('deletion_requested_at')}, ${utc('anonymized_at')},
                  membership_tier
           FROM "${schema}".users`,
        );
        const mapped = res.rows.map((r) => {
          const out: Record<string, unknown> & { _id: Types.ObjectId } = {
            _id: new Types.ObjectId(r.id),
          };
          if (r.email !== null) out.email = r.email;
          if (r.revenuecat_app_user_id !== null) {
            out.revenuecat_app_user_id = r.revenuecat_app_user_id;
          }
          if (r.disabled !== null) out.disabled = r.disabled;
          if (r.deletion_requested_at !== null) {
            out.deletion_requested_at = new Date(r.deletion_requested_at);
          }
          if (r.anonymized_at !== null) {
            out.anonymized_at = new Date(r.anonymized_at);
          }
          if (r.membership_tier !== null)
            out.membership_tier = r.membership_tier;
          return out;
        });
        return sortByInsertionOrder('users', mapped);
      }
      if (collection === 'memberships') {
        const res = await pool.query(
          `SELECT id, user_id, tier_id, ${utc('tier_assignment_started_at')},
                  status, ${utc('start_date')}, ${utc('end_date')},
                  ${utc('cancelled_at')}, cancellation_reason, source,
                  provider_app_user_id, provider_entitlement_id,
                  provider_product_id, provider_store, provider_management_url,
                  provider_environment, provider_status, will_renew,
                  ${utc('original_purchase_at')}, ${utc('last_verified_at')},
                  ${utc('provider_observed_at')}, ${utc('benefits_terminated_at')},
                  provider_entitlement_periods, provider_snapshot_sha256
           FROM "${schema}".memberships`,
        );
        const mapped = res.rows.map((r) => {
          const out: Record<string, unknown> & { _id: Types.ObjectId } = {
            _id: new Types.ObjectId(r.id),
          };
          if (r.user_id !== null) out.user_id = new Types.ObjectId(r.user_id);
          if (r.tier_id !== null) out.tier_id = new Types.ObjectId(r.tier_id);
          if (r.tier_assignment_started_at !== null) {
            out.tier_assignment_started_at = new Date(
              r.tier_assignment_started_at,
            );
          }
          if (r.status !== null) out.status = r.status;
          if (r.start_date !== null) out.start_date = new Date(r.start_date);
          if (r.end_date !== null) out.end_date = new Date(r.end_date);
          out.cancelled_at = r.cancelled_at ? new Date(r.cancelled_at) : null;
          out.cancellation_reason = r.cancellation_reason ?? null;
          if (r.source !== null) out.source = r.source;
          if (r.provider_app_user_id !== null) {
            out.provider_app_user_id = r.provider_app_user_id;
          }
          if (r.provider_entitlement_id !== null) {
            out.provider_entitlement_id = r.provider_entitlement_id;
          }
          if (r.provider_product_id !== null) {
            out.provider_product_id = r.provider_product_id;
          }
          if (r.provider_store !== null) out.provider_store = r.provider_store;
          if (r.provider_management_url !== null) {
            out.provider_management_url = r.provider_management_url;
          }
          if (r.provider_environment !== null) {
            out.provider_environment = r.provider_environment;
          }
          if (r.provider_status !== null) {
            out.provider_status = r.provider_status;
          }
          if (r.will_renew !== null) out.will_renew = r.will_renew;
          if (r.original_purchase_at !== null) {
            out.original_purchase_at = new Date(r.original_purchase_at);
          }
          if (r.last_verified_at !== null) {
            out.last_verified_at = new Date(r.last_verified_at);
          }
          if (r.provider_observed_at !== null) {
            out.provider_observed_at = new Date(r.provider_observed_at);
          }
          if (r.benefits_terminated_at !== null) {
            out.benefits_terminated_at = new Date(r.benefits_terminated_at);
          }
          if (Array.isArray(r.provider_entitlement_periods)) {
            out.provider_entitlement_periods =
              r.provider_entitlement_periods.map(
                (p: Record<string, unknown>) => ({
                  ...p,
                  start_date: new Date(String(p.start_date)),
                  end_date: new Date(String(p.end_date)),
                  tier_id: new Types.ObjectId(String(p.tier_id)),
                }),
              );
          }
          if (r.provider_snapshot_sha256 !== null) {
            out.provider_snapshot_sha256 = r.provider_snapshot_sha256;
          }
          return out;
        });
        return sortByInsertionOrder('memberships', mapped);
      }
      if (collection === 'gogopass_enrollment_permits') {
        const res = await pool.query(
          `SELECT id, slot::text AS slot, status, user_id, app_user_id,
                  ${utc('reserved_until')}, reservation_attempt_id,
                  ${utc('activated_at')}, ${utc('purchase_started_at')},
                  provider_inactive_observations::text AS provider_inactive_observations,
                  ${utc('last_provider_inactive_at')},
                  last_provider_inactive_at_is_null,
                  last_provider_status, reconciliation_history
           FROM "${schema}".gogopass_enrollment_permits`,
        );
        const mapped = res.rows.map((r) => {
          const out: Record<string, unknown> & { _id: Types.ObjectId } = {
            _id: new Types.ObjectId(r.id),
          };
          if (r.slot !== null) out.slot = Number(r.slot);
          if (r.status !== null) out.status = r.status;
          if (r.user_id !== null) out.user_id = new Types.ObjectId(r.user_id);
          if (r.app_user_id !== null) out.app_user_id = r.app_user_id;
          if (r.reserved_until !== null) {
            out.reserved_until = new Date(r.reserved_until);
          }
          if (r.reservation_attempt_id !== null) {
            out.reservation_attempt_id = r.reservation_attempt_id;
          }
          if (r.activated_at !== null) {
            out.activated_at = new Date(r.activated_at);
          }
          if (r.purchase_started_at !== null) {
            out.purchase_started_at = new Date(r.purchase_started_at);
          }
          if (r.provider_inactive_observations !== null) {
            out.provider_inactive_observations = Number(
              r.provider_inactive_observations,
            );
          }
          if (r.last_provider_inactive_at !== null) {
            out.last_provider_inactive_at = new Date(
              r.last_provider_inactive_at,
            );
          } else if (r.last_provider_inactive_at_is_null === true) {
            out.last_provider_inactive_at = null;
          }
          if (r.last_provider_status !== null) {
            out.last_provider_status = r.last_provider_status;
          }
          if (Array.isArray(r.reconciliation_history)) {
            out.reconciliation_history =
              r.reconciliation_history.map(reviveDatesInHistory);
          }
          return out;
        });
        return sortByInsertionOrder('gogopass_enrollment_permits', mapped);
      }
      return [];
    },
  };
}

describePostgres('PostgresCustomerEntitlementAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('entmain');
    brokenSchema = await server.createSchema('entbroken');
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
        new PostgresCustomerEntitlementAdapter(
          {} as PgConnection,
          'bad"; DROP',
        ),
    ).toThrow(/schema/i);
  });

  describeCustomerEntitlementPortContract(
    'PostgreSQL',
    () =>
      harness(
        () => pool,
        () => schema,
        () => brokenSchema,
      ),
    { omitUsersNullMarkers: true },
  );

  describeCustomerEntitlementRaces('PostgreSQL', () =>
    harness(
      () => pool,
      () => schema,
      () => brokenSchema,
    ),
  );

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

    describeCustomerEntitlementPortContract(
      `PostgreSQL, ${ZONE}`,
      () =>
        harness(
          () => zonePool,
          () => schema,
          () => brokenSchema,
        ),
      { omitUsersNullMarkers: true },
    );
  });
});
