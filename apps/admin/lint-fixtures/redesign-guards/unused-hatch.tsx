/**
 * A well-formed `guard-ok:` over a line that breaks no guard, and nothing
 * else: the hatch alone must fail the build (#5318 round 3 L1).
 *
 * Not reachable from the app; `lint-fixtures/` is outside `src`.
 */
type Row = { createdAt: Date };

export function unusedHatchOnly(row: Row) {
  // guard-ok: money-to-fixed nothing on the next line prints money
  return row.createdAt.getTime();
}
