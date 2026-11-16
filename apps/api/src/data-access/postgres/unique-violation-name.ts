/**
 * The constraint or index a unique violation names, read only from the fields
 * the error carries, never from its message text:
 * 1. a driver error converted by `@prisma/adapter-pg`: its `cause.constraint`
 *    is `{ index }` when the server named a constraint, and Prisma puts that
 *    error at `meta.driverAdapterError` (`P2010` for a raw statement);
 * 2. a `constraint` property on the error itself (a bare `pg` error's field).
 * An error that names none gives `undefined`, and the caller then does not
 * treat it as its own duplicate.
 */
export function uniqueViolationName(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null) return undefined;
  const record = error as {
    constraint?: unknown;
    meta?: {
      driverAdapterError?: { cause?: { constraint?: { index?: unknown } } };
    };
  };
  const index = record.meta?.driverAdapterError?.cause?.constraint?.index;
  if (typeof index === 'string') return index;
  return typeof record.constraint === 'string' ? record.constraint : undefined;
}
