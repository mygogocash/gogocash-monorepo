/**
 * The dropped-tap counts, the `tracking_tap_drop_counts` collection, as a
 * port of the data-access layer (#6398 Part 1). One document per Bangkok
 * calendar day, keyed by the day itself, holding how many taps
 * `TrackingTapService` dropped when its writer was saturated. The daily ops
 * report reads the collection by name (`ops-alert/failed-taps.reader.ts`).
 */
export abstract class TrackingTapDropCountPort {
  /**
   * Adds `count` to the day's total and stamps the document with `at`, the
   * caller's clock. The first call of a day creates the document with a total
   * of `count`; a later one adds to it. Throws when the store fails.
   */
  abstract addToDay(day: string, count: number, at: Date): Promise<void>;
}
