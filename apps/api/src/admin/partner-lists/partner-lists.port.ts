import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * A partner's `partner_feed_baselines` row as stored, every field kept as the
 * store holds it (#6402 Part 31). The service trusts none of these values: it
 * reads each one through its own checks (a count must be a whole number, a
 * date a `Date` or a date text), so a row with odd stored values reaches it
 * unchanged, as it did before the move. `_id` is the partner's source name.
 */
export type PartnerFeedBaselineRow = {
  _id: string;
  last_good_count?: unknown;
  last_good_at?: unknown;
  last_refused_count?: unknown;
  last_refused_at?: unknown;
  last_refused_why?: unknown;
  accepted_count?: unknown;
  accepted_previous_count?: unknown;
  accepted_refused_at?: unknown;
  accepted_at?: unknown;
  accepted_by_label?: unknown;
};

/**
 * What accepting a partner's refused list writes, and the refusal it must
 * still be.
 */
export type PartnerListAcceptance = {
  /**
   * The refused list the admin previewed: when it was read and how many
   * brands it had. The write lands only while it is still the partner's
   * pending short-list refusal, and it becomes the new last good list.
   */
  refusedAt: Date;
  refusedCount: number;
  /** The partner's last good count before the accept, or null when none. */
  previousCount: number | null;
  acceptedAt: Date;
  /** The admin who accepted. The row keeps the first 128 characters. */
  acceptedById: string;
  /** The admin's label. The row keeps the first 320 characters. */
  acceptedByLabel: string;
  reason: string;
};

/**
 * The partner feed baselines the admin "accept this list" page reads and
 * writes (#3112, #6402 Part 31): one row per partner network, keyed by its
 * source name. Every method rejects when the store fails; none answers an
 * empty list, a null or `'stale'` for a store failure.
 */
export abstract class PartnerListsPort {
  /**
   * The rows of the named partners, each at most once, in no promised order.
   * A partner with no row is left out; a row of another partner is never
   * answered.
   */
  abstract listBaselines(
    sources: readonly string[],
  ): Promise<PartnerFeedBaselineRow[]>;

  /**
   * One partner's row, or null when it has none. With a token, the read runs
   * inside that transaction and sees its writes; with null, outside any.
   */
  abstract readBaseline(
    source: string,
    tx: TransactionToken | null,
  ): Promise<PartnerFeedBaselineRow | null>;

  /**
   * Inside `tx`: makes the refused list the partner's last good list, only
   * while that refusal is still pending. The row must be the partner's, its
   * refusal must be the one previewed (`refusedAt`, `refusedCount`) and a
   * short-list refusal, and its last good list must be older than the
   * refusal or have no time. Then the refused list becomes the last good
   * list (its count, and its read time as `last_good_at`), and the accept is
   * recorded on the row: the accepted count, the previous count, the refusal
   * time, when, by whom (id and label, cut to 128 and 320 characters) and
   * why. Answers `'accepted'` when the row matched, `'stale'` when no row did
   * (another write moved the refusal or the last good list first, or the
   * partner has no row); a stale call changes nothing.
   */
  abstract acceptRefusedList(
    source: string,
    acceptance: PartnerListAcceptance,
    tx: TransactionToken,
  ): Promise<'accepted' | 'stale'>;
}
