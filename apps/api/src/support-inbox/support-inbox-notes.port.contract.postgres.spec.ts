import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  pgRaw,
  pgSql,
  pgTable,
  toPgPoolExecutor,
  type PgPoolConnection,
} from 'src/data-access/postgres/pg-sql';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  describeSupportInboxNotesPortContract,
  type SupportInboxNotesContractHarness,
} from './support-inbox-notes.port.contract';
import { PostgresSupportInboxNotesAdapter } from './support-inbox-notes.postgres.adapter';

/**
 * PostgreSQL 19 contract spec for `SupportInboxNotesPort`
 * (`0050_involve_offer_support_and_billing_gaps.sql`: `support_member_notes`
 * and `support_saved_replies`), plus TimeZone and malformed-ObjectId guards.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[support-inbox-notes postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function harness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): SupportInboxNotesContractHarness {
  const notesTable = pgTable('support_member_notes', schema);
  const repliesTable = pgTable('support_saved_replies', schema);
  const executor = toPgPoolExecutor(pool);

  return {
    port: () => new PostgresSupportInboxNotesAdapter(pool, schema),
    brokenPort: () => new PostgresSupportInboxNotesAdapter(pool, brokenSchema),
    reset: async () => {
      await executor.execute(
        pgSql`TRUNCATE TABLE ${notesTable}, ${repliesTable} RESTART IDENTITY`,
      );
    },
    storeNote: async (row) => {
      const iso = row.createdAt.toISOString();
      await executor.execute(pgSql`
        INSERT INTO ${notesTable} (
          id, user_id, text, author_id, author_label, created_at, updated_at
        ) VALUES (
          ${row._id},
          ${row.user_id},
          ${row.text},
          ${row.author_id},
          ${row.author_label},
          ${iso}::timestamptz,
          ${iso}::timestamptz
        )
      `);
    },
    storeReply: async (row) => {
      const iso = row.updatedAt.toISOString();
      await executor.execute(pgSql`
        INSERT INTO ${repliesTable} (
          id, title, body, updated_by_admin_id, updated_by_label, created_at, updated_at
        ) VALUES (
          ${row._id},
          ${row.title},
          ${row.body},
          ${row.updated_by_admin_id},
          ${row.updated_by_label},
          ${iso}::timestamptz,
          ${iso}::timestamptz
        )
      `);
    },
    storedNotes: async () => {
      const rows = await executor.query<{
        id: string;
        user_id: string;
        text: string;
        author_id: string;
        author_label: string;
        created_at_utc: string;
      }>(pgSql`
        SELECT
          id,
          user_id,
          text,
          author_id,
          author_label,
          to_char(created_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS created_at_utc
        FROM ${notesTable}
        ORDER BY id ASC
      `);
      return rows.map((row) => ({
        _id: row.id,
        user_id: row.user_id,
        text: row.text,
        author_id: row.author_id,
        author_label: row.author_label,
        createdAt: new Date(row.created_at_utc),
      }));
    },
    storedReplies: async () => {
      const rows = await executor.query<{
        id: string;
        title: string;
        body: string;
        updated_by_admin_id: string;
        updated_by_label: string;
        updated_at_utc: string;
      }>(pgSql`
        SELECT
          id,
          title,
          body,
          updated_by_admin_id,
          updated_by_label,
          to_char(updated_at AT TIME ZONE 'UTC', ${pgRaw(UTC_FMT)}) AS updated_at_utc
        FROM ${repliesTable}
        ORDER BY id ASC
      `);
      return rows.map((row) => ({
        _id: row.id,
        title: row.title,
        body: row.body,
        updated_by_admin_id: row.updated_by_admin_id,
        updated_by_label: row.updated_by_label,
        updatedAt: new Date(row.updated_at_utc),
      }));
    },
  };
}

describe('PostgresSupportInboxNotesAdapter (no server)', () => {
  it('refuses a schema name outside [a-z_][a-z0-9_]*', () => {
    const conn = {} as PgPoolConnection;
    expect(
      () => new PostgresSupportInboxNotesAdapter(conn, 'bad"; DROP'),
    ).toThrow(/schema name/);
  });
});

describePostgres('PostgresSupportInboxNotesAdapter on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('supportnotes');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool();
    await applyAllMigrations(pool, schema);

    await pool.query(`
      CREATE VIEW "${brokenSchema}".support_member_notes AS
      SELECT (1 / 0)::text AS id,
             ''::text AS user_id,
             ''::text AS text,
             ''::text AS author_id,
             ''::text AS author_label,
             now() AS created_at,
             now() AS updated_at
      WHERE (1 / 0) = 1;

      CREATE VIEW "${brokenSchema}".support_saved_replies AS
      SELECT (1 / 0)::text AS id,
             ''::text AS title,
             ''::text AS body,
             ''::text AS updated_by_admin_id,
             ''::text AS updated_by_label,
             now() AS created_at,
             now() AS updated_at
      WHERE (1 / 0) = 1;
    `);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeSupportInboxNotesPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  describe('PostgreSQL-specific guards', () => {
    it('rejects malformed ObjectIds before sending queries', async () => {
      const h = harness(pool, schema, brokenSchema);
      await expect(h.port().listMemberNotes(['not-an-id'])).rejects.toThrow(
        /24-character hex/,
      );
      await expect(
        h.port().deleteMemberNote('not-an-id', ['64b0000000000000000000a1']),
      ).rejects.toThrow(/24-character hex/);
      await expect(h.port().deleteNotesForUser('not-an-id')).rejects.toThrow(
        /24-character hex/,
      );
      await expect(h.port().deleteSavedReply('not-an-id')).rejects.toThrow(
        /24-character hex/,
      );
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
      zonePool = server.newPool();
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

    describeSupportInboxNotesPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
