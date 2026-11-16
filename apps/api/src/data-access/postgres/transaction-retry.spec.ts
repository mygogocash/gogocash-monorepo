import type { TransactionToken } from '../transaction.port';
import { isRetryableTransactionError, sqlStateOf } from './transaction-retry';
import {
  isPostgresUniqueViolation,
  postgresClientOf,
  postgresDuplicateIn,
} from './transaction.postgres.adapter';

/**
 * The three shapes Prisma 7.10.1 uses for one SQLSTATE, as the library test
 * recorded them. No database: the helper must not need one to read an error.
 */
function rawStatement(sqlstate: string): Error {
  const driver = new Error('driver');
  (driver as { cause?: unknown }).cause = {
    originalCode: sqlstate,
    kind: 'postgres',
  };
  const error = new Error('Raw query failed');
  return Object.assign(error, {
    code: 'P2010',
    meta: { driverAdapterError: driver },
  });
}

function modelQuery(sqlstate: string): Error {
  const driver = new Error('driver');
  (driver as { cause?: unknown }).cause = {
    originalCode: sqlstate,
    kind: 'TransactionWriteConflict',
  };
  const error = new Error(
    'Transaction failed due to a write conflict or a deadlock',
  );
  return Object.assign(error, {
    code: 'P2034',
    meta: { driverAdapterError: driver },
  });
}

function bareCommit(sqlstate: string): Error {
  const error = new Error('TransactionWriteConflict');
  return Object.assign(error, {
    cause: { originalCode: sqlstate, kind: 'TransactionWriteConflict' },
  });
}

describe('Prisma transaction error shapes', () => {
  it.each([
    ['P2010', rawStatement],
    ['P2034', modelQuery],
    ['a bare COMMIT error', bareCommit],
  ] as const)(
    'reads 40001 and 40P01 from %s, and does not retry any other SQLSTATE',
    (_name, make) => {
      expect(sqlStateOf(make('40001'))).toBe('40001');
      expect(sqlStateOf(make('40P01'))).toBe('40P01');
      expect(isRetryableTransactionError(make('40001'))).toBe(true);
      expect(isRetryableTransactionError(make('40P01'))).toBe(true);
      expect(isRetryableTransactionError(make('23514'))).toBe(false);
      expect(isRetryableTransactionError(make('55P03'))).toBe(false);
    },
  );

  it('reads a pg error code, and does not treat EPIPE or a Prisma code as a SQLSTATE', () => {
    expect(
      sqlStateOf(Object.assign(new Error('planned'), { code: '40001' })),
    ).toBe('40001');
    const pipe = Object.assign(new Error('pipe'), { code: 'EPIPE' });
    expect(sqlStateOf(pipe)).toBeUndefined();
    expect(isRetryableTransactionError(pipe)).toBe(false);
    expect(
      sqlStateOf(Object.assign(new Error('raw'), { code: 'P2010' })),
    ).toBeUndefined();
    expect(isRetryableTransactionError(new Error('plain'))).toBe(false);
  });

  it('treats P2002 and a raw 23505 as unique violations, and not a serialization failure', () => {
    const model = Object.assign(new Error('unique'), { code: 'P2002' });
    const raw = rawStatement('23505');
    const pg = Object.assign(new Error('duplicate'), { code: '23505' });
    expect(isPostgresUniqueViolation(model)).toBe(true);
    expect(isPostgresUniqueViolation(raw)).toBe(true);
    expect(isPostgresUniqueViolation(pg)).toBe(true);
    expect(isPostgresUniqueViolation(rawStatement('40001'))).toBe(false);
    expect(isPostgresUniqueViolation(new Error('no'))).toBe(false);
  });

  it('poisons a token, and postgresClientOf then throws that duplicate at once', () => {
    const tx = { kind: 'transaction-token' } as TransactionToken;
    const cause = new Error('first');
    const error = postgresDuplicateIn(tx, cause);
    expect(error.cause).toBe(cause);
    expect(() => postgresClientOf(tx)).toThrow(error);
    expect(postgresDuplicateIn(tx, new Error('second'))).toBe(error);
    expect(() => postgresClientOf({ kind: 'transaction-token' })).toThrow(
      'not a PostgreSQL transaction token',
    );
  });
});
