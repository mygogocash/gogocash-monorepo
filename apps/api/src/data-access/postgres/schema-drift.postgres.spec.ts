import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { listMigrationFiles } from './migration-runner';
import {
  applyAllMigrations,
  MONEY_CORE_TABLES,
  readCoreMapping,
} from './money-core.testing';

/**
 * #6409 (Neon S2.2): no drift between the migration files and what they are
 * known to build.
 *
 * The migration runner applies every file in migrations/, in order, to an
 * empty schema, as a deploy does. The catalog of the result is printed in
 * one fixed form: each table with its columns, types, collations,
 * nullability and defaults, each constraint, each index with its predicate,
 * each domain, the runner's own schema_migrations table, and anything else
 * the schema holds. It is compared with the committed snapshot,
 * schema-snapshot.txt. A migration that changes what is built without the
 * snapshot fails here; so does a snapshot edited by hand.
 *
 * The snapshot is the reference, not Prisma's view: the Prisma schema engine
 * is switched off in this repository (`prisma:generate` points it at
 * prisma/schema-engine-disabled.cjs), and a Prisma schema could not hold the
 * partial predicates, NULLS NOT DISTINCT, the lower() key or the CHECKs.
 *
 * To refresh the snapshot after a reviewed migration change, run this spec
 * with WRITE_POSTGRES_SCHEMA_SNAPSHOT=1 and commit the file with the
 * migration.
 *
 * The second part reads docs/migration/postgres-core-mapping.md and checks
 * it against the same catalog: every column of the money core has a row,
 * every row names a column that exists with that type and null rule, and
 * the unique-key list is exactly the unique indexes built.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[schema drift] skipped: ${skipReason}`);
}

const SNAPSHOT = path.join(__dirname, 'schema-snapshot.txt');
const HEADER = [
  '# The schema every file in migrations/ builds on an empty schema, as',
  '# schema-drift.postgres.spec.ts prints it. Do not edit by hand: run that',
  '# spec with WRITE_POSTGRES_SCHEMA_SNAPSHOT=1 and commit the result with',
  '# the migration that changed it.',
];

interface ColumnFact {
  table: string;
  column: string;
  type: string;
  notnull: boolean;
}

/**
 * The catalog of `schema`, one line per fact, in a fixed order. Read inside
 * one transaction whose search_path is the schema, so the printed
 * definitions name nothing by schema; the schema's random name is replaced
 * all the same, in case a definition still carries it.
 */
async function dumpSchema(pool: Pool, schema: string): Promise<string> {
  const client = await pool.connect();
  const lines: string[] = [...HEADER];
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('search_path', $1, true)`, [schema]);
    const namespace = (
      await client.query(`SELECT oid FROM pg_namespace WHERE nspname = $1`, [
        schema,
      ])
    ).rows[0] as { oid: number };

    const domains = await client.query(
      `SELECT ty.oid, ty.typname,
              format_type(ty.typbasetype, ty.typtypmod) AS base,
              ty.typnotnull, ty.typdefault
         FROM pg_type ty
        WHERE ty.typnamespace = $1 AND ty.typtype = 'd'
        ORDER BY ty.typname`,
      [namespace.oid],
    );
    for (const domain of domains.rows as Array<{
      oid: number;
      typname: string;
      base: string;
      typnotnull: boolean;
      typdefault: string | null;
    }>) {
      lines.push(
        `domain ${domain.typname} ${domain.base}` +
          (domain.typnotnull ? ' NOT NULL' : '') +
          (domain.typdefault !== null ? ` DEFAULT ${domain.typdefault}` : ''),
      );
      const checks = await client.query(
        `SELECT conname, pg_get_constraintdef(oid, true) AS def
           FROM pg_constraint WHERE contypid = $1 ORDER BY conname`,
        [domain.oid],
      );
      for (const check of checks.rows as Array<{
        conname: string;
        def: string;
      }>) {
        lines.push(`  constraint ${check.conname} ${check.def}`);
      }
    }

    const relations = await client.query(
      `SELECT c.oid, c.relname, c.relkind FROM pg_class c
        WHERE c.relnamespace = $1 AND c.relkind NOT IN ('i', 'I')
        ORDER BY c.relkind, c.relname`,
      [namespace.oid],
    );
    for (const relation of relations.rows as Array<{
      oid: number;
      relname: string;
      relkind: string;
    }>) {
      if (relation.relkind !== 'r' && relation.relkind !== 'p') {
        lines.push(`relation ${relation.relname} kind ${relation.relkind}`);
        continue;
      }
      lines.push(`table ${relation.relname}`);
      const columns = await client.query(
        `SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type,
                CASE WHEN a.attcollation <> 0 AND a.attcollation <> ty.typcollation
                     THEN co.collname END AS collation,
                a.attnotnull, a.attidentity, a.attgenerated,
                pg_get_expr(d.adbin, d.adrelid) AS default
           FROM pg_attribute a
           JOIN pg_type ty ON ty.oid = a.atttypid
           LEFT JOIN pg_collation co ON co.oid = a.attcollation
           LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
          WHERE a.attrelid = $1 AND a.attnum > 0 AND NOT a.attisdropped
          ORDER BY a.attnum`,
        [relation.oid],
      );
      for (const column of columns.rows as Array<{
        attname: string;
        type: string;
        collation: string | null;
        attnotnull: boolean;
        attidentity: string;
        attgenerated: string;
        default: string | null;
      }>) {
        lines.push(
          `  column ${column.attname} ${column.type}` +
            (column.collation ? ` COLLATE "${column.collation}"` : '') +
            (column.attnotnull ? ' NOT NULL' : '') +
            (column.default !== null && column.attgenerated === ''
              ? ` DEFAULT ${column.default}`
              : '') +
            (column.attgenerated === 's'
              ? ` GENERATED ALWAYS AS (${column.default}) STORED`
              : '') +
            (column.attidentity === 'a'
              ? ' GENERATED ALWAYS AS IDENTITY'
              : '') +
            (column.attidentity === 'd'
              ? ' GENERATED BY DEFAULT AS IDENTITY'
              : ''),
        );
      }
      const constraints = await client.query(
        `SELECT conname, pg_get_constraintdef(oid, true) AS def
           FROM pg_constraint WHERE conrelid = $1 ORDER BY conname`,
        [relation.oid],
      );
      for (const constraint of constraints.rows as Array<{
        conname: string;
        def: string;
      }>) {
        lines.push(`  constraint ${constraint.conname} ${constraint.def}`);
      }
      const indexes = await client.query(
        `SELECT c.relname, pg_get_indexdef(i.indexrelid) AS def
           FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
          WHERE i.indrelid = $1 ORDER BY c.relname`,
        [relation.oid],
      );
      for (const index of indexes.rows as Array<{
        relname: string;
        def: string;
      }>) {
        lines.push(`  index ${index.relname} ${index.def}`);
      }
    }

    const types = await client.query(
      `SELECT ty.typname, ty.typtype FROM pg_type ty
        WHERE ty.typnamespace = $1 AND ty.typtype NOT IN ('d', 'b')
          AND ty.typrelid = 0
        ORDER BY ty.typname`,
      [namespace.oid],
    );
    for (const type of types.rows as Array<{
      typname: string;
      typtype: string;
    }>) {
      lines.push(`type ${type.typname} kind ${type.typtype}`);
    }
    const routines = await client.query(
      `SELECT p.oid::regprocedure::text AS signature FROM pg_proc p
        WHERE p.pronamespace = $1 ORDER BY 1`,
      [namespace.oid],
    );
    for (const routine of routines.rows as Array<{ signature: string }>) {
      lines.push(`routine ${routine.signature}`);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
  return `${lines.join('\n').split(schema).join('<schema>')}\n`;
}

/** Each column of the money core, with its printed type and null rule. */
async function moneyColumns(pool: Pool, schema: string): Promise<ColumnFact[]> {
  const result = await pool.query(
    `SELECT t.relname AS table, a.attname AS column,
            -- A domain of this schema by its bare name: format_type would
            -- add the schema, which is not on this session's search_path.
            CASE WHEN ty.typtype = 'd' AND ty.typnamespace = n.oid
                 THEN ty.typname::text
                 ELSE format_type(a.atttypid, a.atttypmod) END
              || CASE WHEN a.attcollation <> 0 AND a.attcollation <> ty.typcollation
                      THEN ' COLLATE "' || co.collname || '"' ELSE '' END AS type,
            a.attnotnull AS notnull
       FROM pg_attribute a
       JOIN pg_class t ON t.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
       JOIN pg_type ty ON ty.oid = a.atttypid
       LEFT JOIN pg_collation co ON co.oid = a.attcollation
      WHERE n.nspname = $1 AND t.relname::text = ANY($2::text[])
        AND a.attnum > 0 AND NOT a.attisdropped`,
    [schema, [...MONEY_CORE_TABLES]],
  );
  return result.rows as ColumnFact[];
}

describeLive('the schema the migrations build (#6409)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let dump: string;

  beforeAll(async () => {
    server = await startTestPostgres();
    pool = server.newPool(2);
    schema = await server.createSchema('drift');
    await applyAllMigrations(pool, schema);
    dump = await dumpSchema(pool, schema);
    if (process.env.WRITE_POSTGRES_SCHEMA_SNAPSHOT === '1') {
      writeFileSync(SNAPSHOT, dump);
    }
  });

  afterAll(async () => {
    await server?.stop();
  });

  it('builds, from every migration file, exactly the committed snapshot', () => {
    expect(listMigrationFiles().length).toBeGreaterThan(0);
    expect(dump).toBe(readFileSync(SNAPSHOT, 'utf8'));
  });

  it('builds the same schema again from an empty one', async () => {
    const again = await server.createSchema('driftagain');
    await applyAllMigrations(pool, again);
    expect(await dumpSchema(pool, again)).toBe(dump);
  });

  describe('docs/migration/postgres-core-mapping.md', () => {
    const mapping = readCoreMapping();
    const stored = mapping.rows.filter((row) => row.table !== '-');

    it('has one row for each column of the money core, and no row for a column that is not built', async () => {
      const built = (await moneyColumns(pool, schema))
        .map((column) => `${column.table}.${column.column}`)
        .sort();
      const listed = stored.map((row) => `${row.table}.${row.column}`).sort();
      expect(listed).toEqual(built);
    });

    it('gives each column the type and null rule it is built with', async () => {
      const facts = new Map(
        (await moneyColumns(pool, schema)).map((column) => [
          `${column.table}.${column.column}`,
          `${column.type} | ${column.notnull ? 'not null' : 'null'}`,
        ]),
      );
      const wrong = stored
        .map((row) => ({
          column: `${row.table}.${row.column}`,
          doc: `${row.type} | ${row.nullable}`,
          built: facts.get(`${row.table}.${row.column}`),
        }))
        .filter((row) => row.doc !== row.built);
      expect(wrong).toEqual([]);
    });

    it('names, for each column in a unique key, an index of its table that holds it', async () => {
      const result = await pool.query(
        `SELECT t.relname AS table, c.relname AS index, pg_get_indexdef(i.indexrelid) AS def
           FROM pg_index i
           JOIN pg_class c ON c.oid = i.indexrelid
           JOIN pg_class t ON t.oid = i.indrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND i.indisunique`,
        [schema],
      );
      const indexes = new Map(
        (
          result.rows as Array<{ table: string; index: string; def: string }>
        ).map((row) => [`${row.table}.${row.index}`, row.def]),
      );
      const wrong = stored.flatMap((row) =>
        row.keys
          .filter((key) => {
            const def = indexes.get(`${row.table}.${key}`);
            const keyPart = def?.slice(def.indexOf('(')) ?? '';
            return !new RegExp(`\\b${row.column}\\b`).test(keyPart);
          })
          .map((key) => `${row.table}.${row.column} -> ${key}`),
      );
      expect(wrong).toEqual([]);
    });

    it('lists exactly the unique keys built on the money core', async () => {
      const result = await pool.query(
        `SELECT t.relname AS table, c.relname AS index
           FROM pg_index i
           JOIN pg_class c ON c.oid = i.indexrelid
           JOIN pg_class t ON t.oid = i.indrelid
           JOIN pg_namespace n ON n.oid = t.relnamespace
          WHERE n.nspname = $1 AND i.indisunique AND NOT i.indisprimary
            AND t.relname::text = ANY($2::text[])`,
        [schema, [...MONEY_CORE_TABLES]],
      );
      const built = (result.rows as Array<{ table: string; index: string }>)
        .map((row) => `${row.table}.${row.index}`)
        .sort();
      const listed = mapping.keys
        .map((key) => `${key.table}.${key.name}`)
        .sort();
      expect(listed).toEqual(built);
    });
  });
});
