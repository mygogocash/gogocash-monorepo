import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { DirectPgTransactionAdapter } from 'src/data-access/postgres/pg-sql';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeLegalDocumentsPortContract,
  type LegalDocumentsContractHarness,
} from './legal-documents.port.contract';
import { PostgresLegalDocumentsAdapter } from './legal-documents.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[legal-documents postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const ACCEPTANCE_TIME_FENCE = 'uniq_test_terms_acceptance_time';
const DECISION_TIME_FENCE = 'uniq_test_terms_decision_time';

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
  useDirectTx = false,
): LegalDocumentsContractHarness {
  const txPort = useDirectTx
    ? new DirectPgTransactionAdapter(pool)
    : new PostgresTransactionAdapter(pool);
  return {
    supportsTextUserId: false,
    port: () => new PostgresLegalDocumentsAdapter(pool, schema),
    brokenPort: () => new PostgresLegalDocumentsAdapter(pool, brokenSchema),
    run: (fn) => txPort.run(fn),
    async reset() {
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".${ACCEPTANCE_TIME_FENCE}`,
      );
      await pool.query(
        `DROP INDEX IF EXISTS "${schema}".${DECISION_TIME_FENCE}`,
      );
      await pool.query(
        `TRUNCATE TABLE "${schema}".legal_documents,
                        "${schema}".legal_document_revisions,
                        "${schema}".users,
                        "${schema}".terms_acceptances,
                        "${schema}".terms_decisions
         RESTART IDENTITY CASCADE`,
      );
    },
    async addAcceptanceTimeFence() {
      await pool.query(
        `CREATE UNIQUE INDEX ${ACCEPTANCE_TIME_FENCE}
         ON "${schema}".terms_acceptances (accepted_at)`,
      );
    },
    async addDecisionTimeFence() {
      await pool.query(
        `CREATE UNIQUE INDEX ${DECISION_TIME_FENCE}
         ON "${schema}".terms_decisions (decided_at)`,
      );
    },
    async seedDocument(doc: Record<string, unknown>) {
      const id = oidHex(doc._id ?? new Types.ObjectId());
      const hasArchivedAt = Object.prototype.hasOwnProperty.call(
        doc,
        'archived_at',
      );
      const archivedAt =
        doc.archived_at instanceof Date || typeof doc.archived_at === 'string'
          ? isoOrNull(doc.archived_at)
          : null;
      const archivedAtIsNull =
        hasArchivedAt && doc.archived_at === null ? true : null;
      await pool.query(
        `INSERT INTO "${schema}".legal_documents (
           id, slug, type, singleton_key, market, revision,
           archived_at, archived_at_is_null, archived_by,
           mongo_version, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6,
           $7::timestamptz, $8, $9,
           $10, $11::timestamptz, $12::timestamptz
         )`,
        [
          id,
          doc.slug,
          doc.type,
          doc.singleton_key ?? null,
          doc.market ?? null,
          doc.revision ?? 0,
          archivedAt,
          archivedAtIsNull,
          doc.archived_by ?? null,
          doc.__v ?? null,
          isoOrNull(doc.createdAt),
          isoOrNull(doc.updatedAt),
        ],
      );
    },
    async seedRevision(doc: Record<string, unknown>) {
      const id = oidHex(doc._id ?? new Types.ObjectId());
      const isNumTitle = typeof doc.title === 'number';
      const isStrEffective = typeof doc.effective_at === 'string';
      await pool.query(
        `INSERT INTO "${schema}".legal_document_revisions (
           id, slug, type, title, title_kind, title_number,
           version, effective_at, effective_at_kind, effective_at_text,
           markdown, content_sha256, publication_status, revision,
           navigation, created_by, updated_by,
           published_at, published_by, publish_request_key, publish_payload_hash,
           cancelled_at, cancelled_by, cancellation_reason,
           mongo_version, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6::jsonb,
           $7, $8::timestamptz, $9, $10,
           $11, $12, $13, $14,
           $15::jsonb, $16, $17,
           $18::timestamptz, $19, $20, $21,
           $22::timestamptz, $23, $24,
           $25, $26::timestamptz, $27::timestamptz
         )`,
        [
          id,
          doc.slug,
          doc.type,
          isNumTitle ? null : (doc.title ?? null),
          isNumTitle ? 'number' : 'string',
          isNumTitle ? JSON.stringify(doc.title) : null,
          doc.version,
          isStrEffective ? null : isoOrNull(doc.effective_at),
          isStrEffective ? 'string' : 'date',
          isStrEffective ? doc.effective_at : null,
          doc.markdown,
          doc.content_sha256,
          doc.publication_status,
          doc.revision ?? 0,
          JSON.stringify(doc.navigation),
          doc.created_by ?? null,
          doc.updated_by ?? null,
          isoOrNull(doc.published_at),
          doc.published_by ?? null,
          doc.publish_request_key ?? null,
          doc.publish_payload_hash ?? null,
          isoOrNull(doc.cancelled_at),
          doc.cancelled_by ?? null,
          doc.cancellation_reason ?? null,
          doc.__v ?? null,
          isoOrNull(doc.createdAt),
          isoOrNull(doc.updatedAt),
        ],
      );
    },
    async storedDocuments() {
      return new PostgresLegalDocumentsAdapter(
        pool,
        schema,
      ).listAdminDocuments();
    },
    async storedRevisions() {
      return new PostgresLegalDocumentsAdapter(
        pool,
        schema,
      ).listAdminRevisions();
    },
    async seedMember(doc: Record<string, unknown>) {
      const id = oidHex(doc._id);
      await pool.query(
        `INSERT INTO "${schema}".users (
           id, id_firebase, terms_version_accepted,
           terms_content_sha256_accepted, terms_accepted_at,
           age_attested_at, updated_at
         ) VALUES (
           $1, $2, $3,
           $4, $5::timestamptz,
           $6::timestamptz, $7::timestamptz
         )`,
        [
          id,
          doc.id_firebase,
          doc.terms_version_accepted ?? null,
          doc.terms_content_sha256_accepted ?? null,
          isoOrNull(doc.terms_accepted_at),
          isoOrNull(doc.age_attested_at),
          isoOrNull(doc.updatedAt),
        ],
      );
    },
    async seedAcceptance(doc: Record<string, unknown>) {
      const id = oidHex(doc._id ?? new Types.ObjectId());
      await pool.query(
        `INSERT INTO "${schema}".terms_acceptances (
           id, user_id, version, content_sha256, accepted_at, source
         ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6)`,
        [
          id,
          oidHex(doc.user_id),
          doc.version,
          doc.content_sha256,
          isoOrNull(doc.accepted_at),
          doc.source ?? null,
        ],
      );
    },
    async seedDecision(doc: Record<string, unknown>) {
      const id = oidHex(doc._id ?? new Types.ObjectId());
      await pool.query(
        `INSERT INTO "${schema}".terms_decisions (
           id, user_id, version, content_sha256, decision, decided_at, source
         ) VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7)`,
        [
          id,
          oidHex(doc.user_id),
          doc.version,
          doc.content_sha256,
          doc.decision,
          isoOrNull(doc.decided_at),
          doc.source,
        ],
      );
    },
    async storedMembers() {
      const res = await pool.query<{
        id: string;
        id_firebase: string;
        terms_version_accepted: string | null;
        terms_content_sha256_accepted: string | null;
        terms_accepted_at: Date | null;
        age_attested_at: Date | null;
        updated_at: Date | null;
      }>(
        `SELECT id, id_firebase, terms_version_accepted,
                terms_content_sha256_accepted, terms_accepted_at,
                age_attested_at, updated_at
         FROM "${schema}".users
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(row.id),
          id_firebase: row.id_firebase,
        };
        if (row.terms_version_accepted !== null) {
          out.terms_version_accepted = row.terms_version_accepted;
        }
        if (row.terms_content_sha256_accepted !== null) {
          out.terms_content_sha256_accepted = row.terms_content_sha256_accepted;
        }
        if (row.terms_accepted_at !== null) {
          out.terms_accepted_at = row.terms_accepted_at;
        }
        if (row.age_attested_at !== null) {
          out.age_attested_at = row.age_attested_at;
        }
        if (row.updated_at !== null) out.updatedAt = row.updated_at;
        return out;
      });
    },
    async storedAcceptances() {
      const res = await pool.query<{
        id: string;
        user_id: string;
        version: string;
        content_sha256: string;
        accepted_at: Date;
        source: string | null;
      }>(
        `SELECT id, user_id, version, content_sha256, accepted_at, source
         FROM "${schema}".terms_acceptances
         ORDER BY seq ASC`,
      );
      return res.rows.map((row) => {
        const out: Record<string, unknown> = {
          _id: new Types.ObjectId(row.id),
          user_id: new Types.ObjectId(row.user_id),
          version: row.version,
          content_sha256: row.content_sha256,
          accepted_at: row.accepted_at,
        };
        if (row.source !== null) out.source = row.source;
        return out;
      });
    },
    async storedDecisions() {
      const res = await pool.query<{
        id: string;
        user_id: string;
        version: string;
        content_sha256: string;
        decision: string;
        decided_at: Date;
        source: string;
      }>(
        `SELECT id, user_id, version, content_sha256, decision, decided_at, source
         FROM "${schema}".terms_decisions
         ORDER BY id COLLATE "C" ASC`,
      );
      return res.rows.map((row) => ({
        _id: new Types.ObjectId(row.id),
        user_id: new Types.ObjectId(row.user_id),
        version: row.version,
        content_sha256: row.content_sha256,
        decision: row.decision,
        decided_at: row.decided_at,
        source: row.source,
      }));
    },
  };
}

async function createBrokenViews(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`CREATE SCHEMA IF NOT EXISTS "${brokenSchema}"`);
  for (const table of [
    'legal_documents',
    'legal_document_revisions',
    'users',
    'terms_acceptances',
    'terms_decisions',
  ]) {
    await pool.query(
      `CREATE OR REPLACE VIEW "${brokenSchema}".${table} AS
       SELECT * FROM "${schema}".${table} WHERE 1 / 0 = 0
       WITH LOCAL CHECK OPTION`,
    );
  }
}

describePostgres('PostgresLegalDocumentsAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('legaldocs');
    brokenSchema = await server.createSchema('legaldocsbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, schema, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeLegalDocumentsPortContract('PostgreSQL 19', () =>
    createHarness(pool, schema, brokenSchema, false),
  );

  describeLegalDocumentsPortContract(
    'PostgreSQL 19 (DirectPgTransactionAdapter)',
    () => createHarness(pool, schema, brokenSchema, true),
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
      zonedPool = server.newPool(4);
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

    describeLegalDocumentsPortContract(`PostgreSQL 19 (${ZONE})`, () =>
      createHarness(zonedPool, schema, brokenSchema, false),
    );
  });
});
