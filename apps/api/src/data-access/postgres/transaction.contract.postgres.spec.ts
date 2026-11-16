import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { describeTransactionContract } from '../transaction.contract';
import type { TransactionToken } from '../transaction.port';
import { generatePrismaClient } from './generate-prisma-client';
import {
  PostgresTransactionAdapter,
  isPostgresUniqueViolation,
  postgresClientOf,
  postgresDuplicateIn,
} from './transaction.postgres.adapter';

/**
 * #6408 Part 3a: the shared transaction contract, unchanged, on the Prisma
 * adapter and a throwaway PostgreSQL 18. Without the binaries the spec skips.
 */
const skipReason = postgresTestSkipReason();
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[transaction postgres spec] skipped: ${skipReason}`);
}

const TABLE = 'tx_contract_rows';

function pgError(message: string, code: string): Error {
  return Object.assign(new Error(message), { code, severity: 'ERROR' });
}

function statementOf(arg: unknown): string {
  if (typeof arg === 'string') return arg.trim().toUpperCase();
  if (typeof arg === 'object' && arg !== null) {
    const text = (arg as { text?: unknown }).text;
    if (typeof text === 'string') return text.trim().toUpperCase();
  }
  return '';
}

describePostgres('PostgresTransactionAdapter on PostgreSQL (#6408)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let reads: Pool;

  beforeAll(async () => {
    generatePrismaClient();
    server = await startTestPostgres();
    schema = await server.createSchema('tx');
    pool = server.newPool(4);
    reads = server.newPool(1);
    await reads.query(
      `CREATE TABLE "${schema}".${TABLE} (
         key text NOT NULL,
         value integer NOT NULL DEFAULT 0,
         CONSTRAINT uniq_key UNIQUE (key)
       )`,
    );
    const connect = pool.connect.bind(pool);
    pool.connect = (async () => {
      const client = await connect();
      const query = client.query.bind(client);
      return new Proxy(client, {
        get(inner, key) {
          const value = Reflect.get(inner, key, inner);
          if (key === 'query') {
            return async (...args: unknown[]) => {
              if (statementOf(args[0]) === 'COMMIT' && commitFailures > 0) {
                commitFailures -= 1;
                // The transaction is still open: Prisma only releases the
                // connection when COMMIT fails, so undo it here first.
                await (query as (text: string) => Promise<unknown>)('ROLLBACK');
                throw pgError('planned commit conflict', '40001');
              }
              return (query as (...a: unknown[]) => unknown)(...args);
            };
          }
          return typeof value === 'function' ? value.bind(inner) : value;
        },
      });
    }) as Pool['connect'];
  });

  afterAll(async () => {
    await server?.stop();
  });

  // Fail the next COMMIT once, after the adapter's own code. The thrown error
  // is a pg error Prisma turns into a bare driver-adapter error (SQLSTATE on
  // cause.originalCode), which is the shape a real commit conflict has.
  let commitFailures = 0;
  beforeEach(() => {
    commitFailures = 0;
  });

  const table = () => `"${schema}".${TABLE}`;
  const sql = (tx: TransactionToken, text: string, ...values: unknown[]) =>
    postgresClientOf(tx).$queryRawUnsafe<Record<string, unknown>[]>(
      text,
      ...values,
    );

  const insertGuarded = async (tx: TransactionToken, key: string) => {
    try {
      await sql(tx, `INSERT INTO ${table()} (key, value) VALUES ($1, 0)`, key);
    } catch (error) {
      if (isPostgresUniqueViolation(error))
        throw postgresDuplicateIn(tx, error);
      throw error;
    }
  };

  describeTransactionContract('PostgreSQL', () => ({
    port: () => new PostgresTransactionAdapter(pool),
    insert: async (tx, key) => {
      await sql(tx, `INSERT INTO ${table()} (key, value) VALUES ($1, 0)`, key);
    },
    insertGuarded,
    insertIfAbsent: async (tx, key) => {
      const rows = await sql(
        tx,
        `INSERT INTO ${table()} (key, value) VALUES ($1, 0)
         ON CONFLICT (key) DO NOTHING
         RETURNING key`,
        key,
      );
      return rows.length === 1 ? 'inserted' : 'exists';
    },
    readForUpdate: async (tx, key) => {
      const rows = await sql(
        tx,
        `SELECT value FROM ${table()} WHERE key = $1 FOR UPDATE`,
        key,
      );
      if (rows.length === 0)
        throw new Error(`missing tx contract row for ${key}`);
      return Number(rows[0].value);
    },
    writeValue: async (tx, key, value) => {
      await sql(
        tx,
        `UPDATE ${table()} SET value = $1 WHERE key = $2`,
        value,
        key,
      );
    },
    committed: async (key) => {
      const result = await reads.query(
        `SELECT count(*)::int AS n FROM ${table()} WHERE key = $1`,
        [key],
      );
      return result.rows[0].n as number;
    },
    committedValue: async (key) => {
      const result = await reads.query(
        `SELECT value FROM ${table()} WHERE key = $1`,
        [key],
      );
      return result.rows.length > 0 ? Number(result.rows[0].value) : null;
    },
    transientError: () => pgError('planned serialization failure', '40001'),
    nonTransientError: () => pgError('planned check violation', '23514'),
    failNextCommit: () => {
      commitFailures = 1;
    },
  }));
});
