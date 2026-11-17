import { HttpException } from '@nestjs/common';

/**
 * The text Prisma gives when a transaction could not get a connection from the
 * pool within `maxWait` (`TRANSACTION_MAX_WAIT_MS`).
 */
const POOL_WAIT_MESSAGE = /Unable to start a transaction in the given time/;

/**
 * Splits the refusals of a burst of claims into the ones that are a pool's
 * capacity (Prisma's P2028 for waiting too long for a connection, never an
 * HttpException) and every other failure. On a named server with a small pool
 * the first kind is expected under load; the second kind is a defect.
 */
export function splitPoolWaitRefusals(rejected: readonly unknown[]): {
  poolWait: unknown[];
  other: unknown[];
} {
  const poolWait: unknown[] = [];
  const other: unknown[] = [];
  for (const error of rejected) {
    (isPoolWait(error) ? poolWait : other).push(error);
  }
  return { poolWait, other };
}

function isPoolWait(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if (error instanceof HttpException) return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return (
    code === 'P2028' &&
    typeof message === 'string' &&
    POOL_WAIT_MESSAGE.test(message)
  );
}
