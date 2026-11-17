import type { partnerPaidWordToKeep } from 'src/common/partner-paid';
import type { CanonicalConversionAddress } from 'src/quest-task-engine/conversion-provider-identity';

/**
 * The tasks module's store calls, as a port of the data-access layer (#6401
 * Part 10a). The paid-to-approved sweep (`TasksService.changeConversionPaid`,
 * a superadmin route) reads and writes conversions and reads the transition
 * journal only through it. `MongoTasksAdapter` is the MongoDB side, and every
 * adapter runs `tasks.port.contract.ts`. The purchase points, the pending pull
 * and the special points move in Part 10b.
 *
 * A conversion comes back as it is stored: every field the row has, with its
 * values as stored. The sweep hands that row to the conversion lifecycle as the
 * payload it re-ingests, so a field left out, or an id turned into text, would
 * change what the lifecycle writes. A conversion's id is its stored `_id`, and
 * it goes back to the port as it came.
 *
 * A store failure throws. No read answers an empty list or a missing row for a
 * database that is down, and no write resolves when it failed. Nothing here
 * runs in a transaction.
 */

/** A conversion's id as the store keeps it, and nothing else of the row. */
export type ConversionRef = { _id: unknown };

/** A conversion as stored: every field the row has, values as stored. */
export type StoredConversion = { _id: unknown } & Record<string, unknown>;

/** The word the partner's paid status leaves on a row before the fold erases it. */
export type PartnerPaidWord = NonNullable<
  ReturnType<typeof partnerPaidWordToKeep>
>;

/**
 * The fields of one journalled transition that the sweep reads. A field the
 * stored transition lacks is absent.
 */
export type ConversionTransition = {
  transition_version?: number;
  to_status?: string;
  quarantined?: boolean;
};

export abstract class TasksPort {
  /**
   * Every conversion whose status is a spelling of approved other than the
   * canonical `approved`: `approved` or `paid` in any mix of case, with any
   * white space before or after (`paid`, `Paid`, `  PAID  `, `Approved`). The
   * exact `approved`, every other status (`unapproved` and `prepaid`
   * included), a status that is not text and a missing status are absent.
   * Each row holds only the id. No limit and no promised order.
   */
  abstract nonCanonicalApprovedConversionIds(): Promise<ConversionRef[]>;

  /**
   * The conversion with this id, as stored, while its status is still a
   * spelling `nonCanonicalApprovedConversionIds` lists. Null when its status
   * has moved to `approved` or anything else, and when no row has the id.
   */
  abstract nonCanonicalApprovedConversion(
    id: unknown,
  ): Promise<StoredConversion | null>;

  /**
   * Writes `word` onto the conversion with this id, only while its status is
   * still exactly `statusAsRead`, the spelling the sweep read. A row whose
   * status has changed since is left as it is, and so is every other row. The
   * write sets the word's fields and, where the store keeps one, the row's
   * update stamp; no other field changes.
   */
  abstract keepPartnerPaidWord(
    id: unknown,
    statusAsRead: string,
    word: PartnerPaidWord,
  ): Promise<void>;

  /**
   * The transitions journalled for the conversion at `address`: those whose
   * source, provider account and provider conversion id all equal the
   * address's. A transition that differs in any one of the three is absent.
   * No promised order.
   */
  abstract conversionTransitions(
    address: CanonicalConversionAddress,
  ): Promise<ConversionTransition[]>;
}
