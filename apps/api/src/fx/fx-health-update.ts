import type { PipelineStage } from 'mongoose';

/**
 * How long a silence must be before the next FX-source failure starts a new
 * count. Shared by the BOT outage row and a refused-fallback row (#5869 R7).
 * A failure at exactly this distance keeps the current count: the comparison
 * is strict.
 */
const FX_HEALTH_GAP_MS = 6 * 60 * 60 * 1000;

/** Stand-in for a missing `last_failed_at`: older than any gap. */
const NO_FAILURE_YET = new Date(0);

/**
 * The pipeline condition "a failure at `at` starts a new count": the row's
 * last failure is more than the gap before it, or there is none. Read before
 * `outageAfterFailure` moves `last_failed_at`; the fallback refusal row uses
 * it to start its list of refused pairs again with the count (#5907 L1).
 */
export function outageRestartsAt(at: Date): Record<string, unknown> {
  const quietSince = new Date(at.getTime() - FX_HEALTH_GAP_MS);
  return {
    $lt: [{ $ifNull: ['$last_failed_at', NO_FAILURE_YET] }, quietSince],
  };
}

/**
 * The outage row after one more failure at `at`, as one aggregation pipeline
 * update, so two processes agree on the start without a read first. The start
 * restarts at `at` when the last failure is more than the gap before it (or
 * there is none); otherwise the earliest start is kept. The last failure only
 * moves forward. Every operand is a date, so no result depends on how Mongo
 * orders a missing field.
 */
export function outageAfterFailure(at: Date): PipelineStage[] {
  const lastFailed = { $ifNull: ['$last_failed_at', NO_FAILURE_YET] };
  return [
    {
      $set: {
        failing_since: {
          $cond: [
            outageRestartsAt(at),
            at,
            { $min: [{ $ifNull: ['$failing_since', at] }, at] },
          ],
        },
        last_failed_at: { $max: [lastFailed, at] },
      },
    },
  ];
}

/**
 * The row after one more screen refused `pairs` at `at`: the episode start
 * and last refusal as the BOT outage keeps them, and the refused pairs added
 * to the list, which starts again when the count does.
 */
export function fallbackRefusalUpdate(
  pairs: readonly string[],
  at: Date,
): PipelineStage[] {
  return [
    {
      $set: {
        refused_pairs: {
          $cond: [
            outageRestartsAt(at),
            { $literal: pairs },
            {
              $setUnion: [
                { $ifNull: ['$refused_pairs', []] },
                { $literal: pairs },
              ],
            },
          ],
        },
      },
    },
    ...outageAfterFailure(at),
  ];
}
