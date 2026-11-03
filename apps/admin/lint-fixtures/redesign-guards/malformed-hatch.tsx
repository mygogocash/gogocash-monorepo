/**
 * A `guard-ok:` with no reason over a line that breaks no guard, and nothing
 * else: the malformed hatch alone must fail the build (#5318 round 3 L1).
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
type Row = { createdAt: Date };

export function malformedHatchOnly(row: Row) {
  // guard-ok: money-to-fixed fine
  return row.createdAt.getTime();
}
