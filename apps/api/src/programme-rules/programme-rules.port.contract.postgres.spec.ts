import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeProgrammeRulesPortContract,
  type ProgrammeRulesContractHarness,
} from './programme-rules.port.contract';
import { PostgresProgrammeRulesAdapter } from './programme-rules.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[programme-rules postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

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

function createHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): ProgrammeRulesContractHarness {
  return {
    port: () => new PostgresProgrammeRulesAdapter(pool, schema),
    brokenPort: () => new PostgresProgrammeRulesAdapter(pool, brokenSchema),
    async reset() {
      await pool.query(
        `TRUNCATE TABLE "${schema}".programme_rules, "${schema}".offers
         RESTART IDENTITY`,
      );
    },
    async stored() {
      const res = await pool.query<{
        id: string;
        source: string;
        programme_id: string;
        kind: string;
        sequence: number;
        allowed_methods: string[];
        prohibited_methods: string[];
        status: string;
        recorded_at: Date;
        programme_name: string | null;
        terms_hash: string | null;
        terms_text: string | null;
        parse_status: string | null;
        offer_ref: string | null;
        source_url: string | null;
        checked_on: Date | null;
        note: string | null;
        recorded_by_id: string | null;
        recorded_by_label: string | null;
        against_terms_hash: string | null;
        contradicts_partner_terms: boolean | null;
      }>(
        `SELECT id, source, programme_id, kind, sequence, allowed_methods,
                prohibited_methods, status, recorded_at, programme_name,
                terms_hash, terms_text, parse_status, offer_ref, source_url,
                checked_on, note, recorded_by_id, recorded_by_label,
                against_terms_hash, contradicts_partner_terms
         FROM "${schema}".programme_rules
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = {
          source: row.source,
          programme_id: row.programme_id,
          kind: row.kind,
          sequence: row.sequence,
          allowed_methods: [...row.allowed_methods],
          prohibited_methods: [...row.prohibited_methods],
          cashback: row.status,
          recorded_at: row.recorded_at,
        };
        if (row.programme_name !== null)
          out.programme_name = row.programme_name;
        if (row.terms_hash !== null) out.terms_hash = row.terms_hash;
        if (row.terms_text !== null) out.terms_text = row.terms_text;
        if (row.parse_status !== null) out.parse_status = row.parse_status;
        if (row.offer_ref !== null) out.offer_ref = row.offer_ref;
        if (row.source_url !== null) out.source_url = row.source_url;
        if (row.checked_on !== null) out.checked_on = row.checked_on;
        if (row.note !== null) out.note = row.note;
        if (row.recorded_by_id !== null)
          out.recorded_by_id = row.recorded_by_id;
        if (row.recorded_by_label !== null) {
          out.recorded_by_label = row.recorded_by_label;
        }
        if (row.against_terms_hash !== null) {
          out.against_terms_hash = row.against_terms_hash;
        }
        if (row.contradicts_partner_terms !== null) {
          out.contradicts_partner_terms = row.contradicts_partner_terms;
        }
        return out;
      });
    },
    async storeRaw(row: Record<string, unknown>) {
      const id = oidHex(row._id ?? new Types.ObjectId());
      await pool.query(
        `INSERT INTO "${schema}".programme_rules (
           id, source, programme_id, kind, sequence, allowed_methods,
           prohibited_methods, status, recorded_at, programme_name,
           terms_hash, terms_text, parse_status, offer_ref, source_url,
           checked_on, note, recorded_by_id, recorded_by_label,
           against_terms_hash, contradicts_partner_terms
         ) VALUES (
           $1, $2, $3, $4, $5, $6::text[], $7::text[], $8, $9::timestamptz,
           $10, $11, $12, $13, $14, $15, $16::timestamptz, $17, $18, $19,
           $20, $21
         )`,
        [
          id,
          row.source,
          row.programme_id,
          row.kind,
          row.sequence,
          Array.isArray(row.allowed_methods) ? row.allowed_methods : [],
          Array.isArray(row.prohibited_methods) ? row.prohibited_methods : [],
          row.cashback,
          isoOrNull(row.recorded_at),
          row.programme_name ?? null,
          row.terms_hash ?? null,
          row.terms_text ?? null,
          row.parse_status ?? null,
          row.offer_ref ? oidHex(row.offer_ref) : null,
          row.source_url ?? null,
          isoOrNull(row.checked_on),
          row.note ?? null,
          row.recorded_by_id ?? null,
          row.recorded_by_label ?? null,
          row.against_terms_hash ?? null,
          row.contradicts_partner_terms ?? null,
        ],
      );
    },
    async storeOffer(row: Record<string, unknown>) {
      const id = oidHex(row._id ?? new Types.ObjectId());
      await pool.query(
        `INSERT INTO "${schema}".offers (
           id, offer_id, merchant_id, offer_name, offer_name_display,
           partner_display_name, partner_description, description,
           source, countries, countries_iso, cashback_allowed,
           status, disabled, partner_availability, is_global
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8,
           $9, $10, $11::jsonb, $12,
           $13, $14, $15, $16
         )`,
        [
          id,
          row.offer_id ?? null,
          row.merchant_id ?? null,
          row.offer_name ?? null,
          row.offer_name_display ?? null,
          row.partner_display_name ?? null,
          row.partner_description ?? null,
          row.description ?? null,
          row.source ?? null,
          row.countries ?? null,
          row.countries_iso !== undefined && row.countries_iso !== null
            ? JSON.stringify(row.countries_iso)
            : null,
          row.cashback_allowed ?? null,
          row.status ?? null,
          row.disabled ?? null,
          row.partner_availability ?? null,
          row.is_global ?? null,
        ],
      );
    },
    async prepareInsertionOrder() {
      // Explicit SQL ORDER BY handles ordering regardless of physical insertion order.
    },
    async restoreStoreOrder() {
      // Nothing to restore.
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  for (const table of ['programme_rules', 'offers']) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS
       SELECT * FROM "${schema}".${table} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresProgrammeRulesAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('progrules');
    brokenSchema = await server.createSchema('progrulesbroken');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeProgrammeRulesPortContract('PostgreSQL 19', () =>
    createHarness(pool, schema, brokenSchema),
  );

  describeZones(`non-UTC TimeZone (${ZONE})`, () => {
    let zonedPool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query<{ name: string }>(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = current.rows[0].name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonedPool = server.newPool(2);
      const { rows } = await zonedPool.query<{ TimeZone: string }>(
        'SHOW TimeZone',
      );
      expect(rows[0]?.TimeZone).toBe(ZONE);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeProgrammeRulesPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(zonedPool, schema, brokenSchema),
    );
  });
});
