/**
 * Which failures mean the whole transaction must run again (#6341, condition 2).
 *
 * Prisma 7.10.1 does not retry, and it does not put the SQLSTATE in one place.
 * The library test on `spike/neon-library-test-prisma-6341` found three shapes:
 * a raw statement is `P2010` and a model query is `P2034`, both with the
 * SQLSTATE at `meta.driverAdapterError.cause.originalCode`; a COMMIT that fails
 * is a bare driver-adapter error with the SQLSTATE at `cause.originalCode`.
 * A `pg` error, and the contract harness, put it on `code` instead.
 *
 * Nothing here reads the database or the clock. The adapter decides whether
 * to wait before the next attempt.
 */

/** Serialization failure and deadlock: the only SQLSTATEs that re-run `fn`. */
const SERIALIZATION_FAILURE = '40001';
const DEADLOCK_DETECTED = '40P01';

/**
 * A SQLSTATE. A digit is required so a Node code of five letters (`EPIPE`)
 * is not read as one. Prisma's own `P2010` style codes are excluded by the
 * caller, because those are client codes, not SQLSTATEs.
 */
const SQLSTATE = /^(?=.*[0-9])[0-9A-Z]{5}$/;
/** Prisma Client error codes (`P2010`, `P2034`, `P2002`), not SQLSTATEs. */
const PRISMA_CODE = /^P[0-9]{4}$/;

function asSqlState(value: unknown): string | undefined {
  if (typeof value !== 'string' || !SQLSTATE.test(value)) return undefined;
  if (PRISMA_CODE.test(value)) return undefined;
  return value;
}

function originalCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  return asSqlState((value as { originalCode?: unknown }).originalCode);
}

/**
 * The SQLSTATE of `error`, or undefined when it has none. Reads the three
 * Prisma shapes and a direct `code`. No I/O.
 */
export function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as {
    code?: unknown;
    cause?: unknown;
    meta?: { driverAdapterError?: unknown };
  };
  const fromMeta = originalCode(
    (record.meta?.driverAdapterError as { cause?: unknown } | undefined)?.cause,
  );
  if (fromMeta) return fromMeta;
  const fromCause = originalCode(record.cause);
  if (fromCause) return fromCause;
  if (typeof record.cause === 'object' && record.cause !== null) {
    const nested = originalCode((record.cause as { cause?: unknown }).cause);
    if (nested) return nested;
  }
  return asSqlState(record.code);
}

/** True when the whole function must run again: 40001 or 40P01, in any shape. */
export function isRetryableTransactionError(error: unknown): boolean {
  const state = sqlStateOf(error);
  return state === SERIALIZATION_FAILURE || state === DEADLOCK_DETECTED;
}
