import { Types } from 'mongoose';

import { utcCol } from 'src/customer-billing/postgres-billing.helpers';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  DirectPgTransactionAdapter,
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import { plainRows } from 'src/offer/offer-plain-rows';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  extraObjectOf,
  mapOfferRowToStored,
  OFFER_SELECT_SQL,
  reviveNestedDates,
  type OfferSqlRow,
} from './admin-offer-postgres.helpers';
import { seedOfferRow, seedTermsRow } from './testing/offer-postgres-seed';
import {
  describeAdminOfferSavePortContract,
  type OfferSaveStore,
} from './admin-offer-save.port.contract';
import { PostgresAdminOfferSaveAdapter } from './admin-offer-save.postgres.adapter';
import { offerAsRead } from './testing/fake-offer-save-models';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[admin-offer-save postgres spec] skipped: ${skipReason}`);
}

type Pool = ReturnType<TestPostgres['newPool']>;
type Row = Record<string, unknown>;

type TermsSqlRow = {
  id: string;
  scope: string | null;
  effective_from: string | null;
  effective_from_kind: string | null;
  effective_from_raw: unknown;
  before: unknown;
  after: unknown;
  actor_id: string | null;
  actor_id_is_null: boolean | null;
  actor_label: unknown;
  actor_role: unknown;
  fee_rate_id: string | null;
  offer_ref: string | null;
  offer_source: string | null;
  offer_id: string | number | null;
  offer_id_kind: string | null;
  offer_id_text: string | null;
  recorded_at: string | null;
  version: number | null;
  extra: unknown;
};

function mapStoredTermsRow(row: TermsSqlRow): Row {
  const extra = extraObjectOf(row.extra);
  const nullFieldsRaw = extra._pg_null_fields;
  const nullFields = Array.isArray(nullFieldsRaw)
    ? new Set(nullFieldsRaw.filter((v): v is string => typeof v === 'string'))
    : new Set<string>();
  const out: Row = { _id: row.id };
  if (row.scope !== null) out.scope = row.scope;
  else if (nullFields.has('scope')) out.scope = null;
  if (row.offer_source !== null) out.offer_source = row.offer_source;
  else if (nullFields.has('offer_source')) out.offer_source = null;
  if (row.offer_id_kind === 'number' && row.offer_id !== null) {
    out.offer_id = Number(row.offer_id);
  } else if (row.offer_id_kind === 'string' && row.offer_id_text !== null) {
    out.offer_id = row.offer_id_text;
  } else if (row.offer_id_kind === 'null') {
    out.offer_id = null;
  }
  if (row.offer_ref !== null) out.offer_ref = row.offer_ref;
  else if (nullFields.has('offer_ref')) out.offer_ref = null;
  if (row.effective_from_kind === 'date' && row.effective_from !== null) {
    out.effective_from = new Date(row.effective_from);
  } else if (row.effective_from_kind === 'string') {
    out.effective_from = String(row.effective_from_raw);
  } else if (row.effective_from_kind === 'number') {
    out.effective_from = Number(row.effective_from_raw);
  } else if (row.effective_from_kind === 'null') {
    out.effective_from = null;
  }
  if (row.before !== null) out.before = reviveNestedDates(row.before);
  else if (nullFields.has('before')) out.before = null;
  if (row.after !== null) out.after = reviveNestedDates(row.after);
  else if (nullFields.has('after')) out.after = null;
  if (row.actor_id_is_null) out.actor_id = null;
  else if (row.actor_id !== null) out.actor_id = row.actor_id;
  if (row.actor_label !== null) {
    out.actor_label = reviveNestedDates(row.actor_label);
  } else if (nullFields.has('actor_label')) {
    out.actor_label = null;
  }
  if (row.actor_role !== null) {
    out.actor_role = reviveNestedDates(row.actor_role);
  } else if (nullFields.has('actor_role')) {
    out.actor_role = null;
  }
  if (row.fee_rate_id !== null) out.fee_rate_id = row.fee_rate_id;
  else if (nullFields.has('fee_rate_id')) out.fee_rate_id = null;
  if (row.recorded_at !== null) out.recorded_at = new Date(row.recorded_at);
  else if (nullFields.has('recorded_at')) out.recorded_at = null;
  if (row.version !== null) out.__v = row.version;
  for (const [k, v] of Object.entries(extra)) {
    if (k === '_pg_null_fields') continue;
    out[k] = reviveNestedDates(v);
  }
  return out;
}

describePostgres('PostgresAdminOfferSaveAdapter on PostgreSQL', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('offersave');
    brokenSchema = await server.createSchema('offersavebroken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(
      `CREATE VIEW "${brokenSchema}".offers AS SELECT DISTINCT * FROM "${schema}".offers WHERE 1 / 0 = 0`,
    );
    await pool.query(
      `CREATE VIEW "${brokenSchema}".brand_terms_versions AS SELECT DISTINCT * FROM "${schema}".brand_terms_versions WHERE 1 / 0 = 0`,
    );
  });

  afterAll(async () => {
    await server?.stop();
  });

  const resetAll = async () => {
    await pool.query(
      `TRUNCATE "${schema}".offers, "${schema}".brand_terms_versions CASCADE`,
    );
  };

  describeAdminOfferSavePortContract('PostgreSQL', () => ({
    port: () => new PostgresAdminOfferSaveAdapter(pool, schema),
    portWithoutTerms: () =>
      new PostgresAdminOfferSaveAdapter(pool, schema, { withTerms: false }),
    transactions: () => new DirectPgTransactionAdapter(pool),
    reset: resetAll,
    store: async (kind: OfferSaveStore, ...rows) => {
      for (const row of rows) {
        if (kind === 'offers') await seedOfferRow(pool, schema, row);
        else await seedTermsRow(pool, schema, row);
      }
    },
    stored: async (kind: OfferSaveStore) => {
      const exec = toPgPoolExecutor(pool);
      if (kind === 'offers') {
        const rows = await exec.query<OfferSqlRow>(
          pgSql`SELECT ${OFFER_SELECT_SQL} FROM ${pgTable('offers', schema)} ORDER BY seq ASC NULLS LAST, id ASC`,
        );
        return rows.map((r) => mapOfferRowToStored(r));
      }
      const rows = await exec.query<TermsSqlRow>(
        pgSql`SELECT id, scope, ${pgRaw(utcCol('effective_from'))},
                     effective_from_kind, effective_from_raw,
                     before, after, actor_id, actor_id_is_null,
                     actor_label, actor_role, fee_rate_id, offer_ref,
                     offer_source, offer_id, offer_id_kind, offer_id_text,
                     ${pgRaw(utcCol('recorded_at'))}, version, extra
              FROM ${pgTable('brand_terms_versions', schema)}`,
      );
      return rows.map(mapStoredTermsRow);
    },
    asRead: (row, options) =>
      plainRows([offerAsRead(row, options)])[0] as Record<string, unknown>,
    idOf: (hex) => hex.toLowerCase(),
    isStoreId: (val) => typeof val === 'string' && /^[0-9a-f]{24}$/.test(val),
    brokenPort: () => new PostgresAdminOfferSaveAdapter(pool, brokenSchema),
  }));

  it('preserves UTC timestamps under America/New_York TimeZone', async () => {
    const tzPool = server.newPool();
    await tzPool.query(`SET TimeZone = 'America/New_York'`);
    const tzAdapter = new PostgresAdminOfferSaveAdapter(tzPool, schema);
    await resetAll();
    const effective = new Date('2026-11-15T05:11:00.000Z');
    const offerId = '6443a1000000000000000099';
    await seedOfferRow(pool, schema, {
      _id: new Types.ObjectId(offerId),
      offer_id: 7099,
      merchant_id: 7099,
      offer_name: 'TZ Offer',
      createdAt: effective,
      updatedAt: effective,
    });
    const edited = await tzAdapter.editProgramme(
      offerId,
      { set: { categories_normalized: 'tz' } },
      null,
    );
    if (!edited) throw new Error('expected edited offer');
    expect((edited.createdAt as Date).toISOString()).toBe(
      effective.toISOString(),
    );
    await tzPool.end();
  });

  it('refuses an unsafe schema identifier', () => {
    expect(
      () =>
        new PostgresAdminOfferSaveAdapter({} as PgPoolConnection, 'Bad-Schema'),
    ).toThrow(/schema/);
  });
});
