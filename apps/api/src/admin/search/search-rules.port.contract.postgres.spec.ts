import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeSearchRulesPortContract,
  type RulesStore,
  type SearchRulesContractHarness,
} from './search-rules.port.contract';
import {
  decodeSearchRuleRow,
  encodeSearchRuleRow,
  PostgresSearchRulesAdapter,
} from './search-rules.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[search-rules postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

type Row = Record<string, unknown>;

async function insertRuleRow(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
): Promise<void> {
  const e = encodeSearchRuleRow(row);
  const table = pgTable('search_boost_rules', schema);
  await db.execute(pgSql`
    INSERT INTO ${table} (
      id, offer_id, offer_id_kind, offer_id_raw,
      treatment, treatment_text, keywords, keywords_raw,
      weight, weight_kind, weight_raw, boost_weight, reason,
      is_active, is_active_raw, created_at, updated_at,
      stored_null_keys, extra
    ) VALUES (
      ${e.id}, ${e.offerIdCol}, ${e.offerIdKind}, ${e.offerIdRaw === null ? null : JSON.stringify(e.offerIdRaw)}::jsonb,
      ${e.treatmentCol}, ${e.treatmentText}, ${e.keywordsCol}, ${e.keywordsRaw === null ? null : JSON.stringify(e.keywordsRaw)}::jsonb,
      ${e.weightCol}, ${e.weightKind}, ${e.weightRaw === null ? null : JSON.stringify(e.weightRaw)}::jsonb, ${e.boostWeightCol}, ${e.reasonCol},
      ${e.isActiveCol}, ${e.isActiveRaw === null ? null : JSON.stringify(e.isActiveRaw)}::jsonb,
      ${e.createdAtIso}::timestamptz, ${e.updatedAtIso}::timestamptz,
      ${e.nullKeys}, ${JSON.stringify(e.extra)}::jsonb
    )
  `);
}

async function insertOfferRow(
  db: PgQueryExecutor,
  schema: string,
  row: Row,
  seq: number,
): Promise<void> {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(row, k);
  const id =
    row._id instanceof Types.ObjectId
      ? row._id.toHexString().toLowerCase()
      : String(row._id).toLowerCase();
  const absentKeys: string[] = [];
  const nullKeys: string[] = [];
  const rawFields: Row = {};
  const known = [
    'offer_name',
    'offer_name_display',
    'countries',
    'countries_iso',
  ];
  for (const field of known) {
    if (!has(field)) absentKeys.push(field);
    else if (row[field] === null) nullKeys.push(field);
  }

  let offerName: string | null = null;
  if (has('offer_name') && row.offer_name !== null) {
    if (typeof row.offer_name === 'string') offerName = row.offer_name;
    else rawFields.offer_name = row.offer_name;
  }

  let offerNameDisplay: string | null = null;
  if (has('offer_name_display') && row.offer_name_display !== null) {
    if (typeof row.offer_name_display === 'string') {
      offerNameDisplay = row.offer_name_display;
    } else {
      rawFields.offer_name_display = row.offer_name_display;
    }
  }

  let countries: string | null = null;
  let countriesKind: string | null = null;
  let countriesRaw: unknown = null;
  if (has('countries')) {
    if (row.countries === null) countriesKind = 'null';
    else if (typeof row.countries === 'string') countries = row.countries;
    else {
      countriesKind = 'raw';
      countriesRaw = row.countries;
    }
  }

  const countriesIso =
    has('countries_iso') && row.countries_iso !== null
      ? JSON.stringify(row.countries_iso)
      : null;

  // source_1_offer_id_1 is UNIQUE (source, offer_id) NULLS NOT DISTINCT;
  // use a unique negative synthetic numeric offer_id for string/missing offer_id rows.
  const offerIdNum =
    typeof row.offer_id === 'number' && Number.isInteger(row.offer_id)
      ? row.offer_id
      : -1000 - seq;
  const offerIdKind =
    row.offer_id === undefined
      ? null
      : typeof row.offer_id === 'number'
        ? 'number'
        : 'string';
  const offerIdRaw =
    typeof row.offer_id === 'string' ? JSON.stringify(row.offer_id) : null;

  const extra: Row = {
    __absent_keys: absentKeys,
    ...(Object.keys(rawFields).length > 0 ? { __raw_fields: rawFields } : {}),
  };

  const table = pgTable('offers', schema);
  await db.execute(pgSql`
    INSERT INTO ${table} (
      id, offer_id, offer_id_kind, offer_id_raw, source,
      offer_name, offer_name_display,
      countries, countries_kind, countries_raw, countries_iso,
      stored_null_keys, extra
    ) VALUES (
      ${id}, ${offerIdNum}, ${offerIdKind}, ${offerIdRaw}::jsonb,
      ${typeof row.source === 'string' ? row.source : `synthetic-${id}`},
      ${offerName}, ${offerNameDisplay},
      ${countries}, ${countriesKind}, ${countriesRaw === null ? null : JSON.stringify(countriesRaw)}::jsonb,
      ${countriesIso}::jsonb,
      ${nullKeys}, ${JSON.stringify(extra)}::jsonb
    )
  `);
}

async function installBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE OR REPLACE VIEW "${brokenSchema}".search_boost_rules AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS offer_id,
      ''::text COLLATE "C" AS offer_id_kind,
      NULL::jsonb AS offer_id_raw,
      ''::text COLLATE "C" AS treatment,
      ''::text COLLATE "C" AS treatment_text,
      '{}'::text[] COLLATE "C" AS keywords,
      NULL::jsonb AS keywords_raw,
      0::numeric AS weight,
      ''::text COLLATE "C" AS weight_kind,
      NULL::jsonb AS weight_raw,
      0::numeric AS boost_weight,
      ''::text AS reason,
      false::boolean AS is_active,
      NULL::jsonb AS is_active_raw,
      NULL::timestamptz AS created_at,
      NULL::timestamptz AS updated_at,
      '{}'::text[] COLLATE "C" AS stored_null_keys,
      NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1;

    CREATE OR REPLACE VIEW "${brokenSchema}".offers AS
    SELECT
      ''::text COLLATE "C" AS id,
      ''::text COLLATE "C" AS offer_name,
      ''::text COLLATE "C" AS offer_name_display,
      ''::text COLLATE "C" AS countries,
      ''::text COLLATE "C" AS countries_kind,
      NULL::jsonb AS countries_raw,
      NULL::jsonb AS countries_iso,
      '{}'::text[] COLLATE "C" AS stored_null_keys,
      NULL::jsonb AS extra
    FROM (VALUES (1)) AS v(n)
    WHERE v.n / (v.n - 1) = 1;
  `);
}

describePostgres(
  'SearchRulesPort contract on PostgreSQL (#6402 Part 25b)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;
    let db: PgQueryExecutor;

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('searchrulesmain');
      brokenSchema = await server.createSchema('searchrulesbroken');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      await installBrokenViews(pool, brokenSchema);
      db = toPgExecutor(pool);
    });

    afterAll(async () => {
      await server?.stop();
    });

    const makeHarness = (
      getPool: () => Pool,
      getDb: () => PgQueryExecutor,
    ): (() => SearchRulesContractHarness) => {
      let offerSeq = 0;
      const h: SearchRulesContractHarness = {
        port: () => new PostgresSearchRulesAdapter(getPool(), schema),
        brokenPort: () =>
          new PostgresSearchRulesAdapter(getPool(), brokenSchema),
        reset: async () => {
          offerSeq = 0;
          await getPool().query(
            `TRUNCATE TABLE "${schema}".search_boost_rules, "${schema}".offers`,
          );
        },
        store: async (kind: RulesStore, ...rows) => {
          for (const row of rows) {
            if (kind === 'rules') {
              await insertRuleRow(getDb(), schema, row);
            } else {
              await insertOfferRow(getDb(), schema, row, ++offerSeq);
            }
          }
        },
        stored: async (kind: RulesStore) => {
          if (kind === 'offers') {
            const rows = await getDb().query<{ id: string }>(pgSql`
              SELECT id FROM ${pgTable('offers', schema)} ORDER BY id ASC
            `);
            return rows.map((r) => ({ _id: r.id }));
          }
          const table = pgTable('search_boost_rules', schema);
          const rows = await getDb().query<
            Parameters<typeof decodeSearchRuleRow>[0]
          >(pgSql`
            SELECT
              id, offer_id, treatment, treatment_text, keywords, keywords_raw,
              weight, weight_kind, weight_raw, boost_weight, reason,
              is_active, is_active_raw,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at_iso,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at_iso,
              stored_null_keys, extra
            FROM ${table}
            ORDER BY id ASC
          `);
          return rows.map((row) => decodeSearchRuleRow(row) as Row);
        },
      };
      return () => h;
    };

    describe('default database TimeZone', () => {
      describeSearchRulesPortContract(
        'PostgreSQL',
        makeHarness(
          () => pool,
          () => db,
        ),
      );
    });

    describeZones(`with database TimeZone ${ZONE}`, () => {
      let zonedPool: Pool;
      let zonedDb: PgQueryExecutor;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const res = await pool.query(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = (res.rows[0] as { name: string }).name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonedPool = server.newPool(4);
        zonedDb = toPgExecutor(zonedPool);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        if (database) {
          await server
            .newPool(1)
            .query(`ALTER DATABASE ${database} RESET TimeZone`);
        }
      });

      describeSearchRulesPortContract(
        `PostgreSQL (${ZONE})`,
        makeHarness(
          () => zonedPool,
          () => zonedDb,
        ),
      );
    });
  },
);
