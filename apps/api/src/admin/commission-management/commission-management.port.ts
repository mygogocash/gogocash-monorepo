import type { AdminCountrySet } from '../scope/admin-geo-scope';

/**
 * CommissionManagementPort: the data-access port of
 * `admin/commission-management` (#6402 Part 41). `CommissionManagementService`
 * reads and writes the store only through it, and
 * `MongoCommissionManagementAdapter` is the MongoDB side. Every adapter runs
 * `commission-management.port.contract.ts`.
 *
 * Each method is one call the service sent before the move, call for call:
 * the brand list read, the programme read, Save link's write, and Get best
 * rate's Fee Structure read, its read just before the write and the write.
 * The programmes belong to `offer` and Fee Structure to `withdraw`; the
 * admin module reads and writes them here as it did before the move (#6402
 * question 2, option A).
 *
 * No method returns a store type: every ObjectId in a row, at any depth,
 * crosses as its 24 lower-case hex characters, and every other stored value
 * crosses as stored. A field the stored row lacks is absent. An id handed to
 * a write is the `_id` a programme row of this port gave, and the store
 * reads it as it read the stored id before the move.
 *
 * A store failure rejects, except where a method says it is logged and
 * swallowed (the two Manual fee flag reads, as the helpers in
 * `offer/program-fee-mode.ts` always did). No method throws at once (a call
 * that cannot even be built rejects too). Only those two methods log.
 */

/**
 * A stored programme as read: every field, every ObjectId as its hex text.
 * The market fields are named only so the scope rule takes the row; they
 * cross as stored, like every other field.
 */
export type CommissionProgrammeRow = {
  _id: string;
  countries_iso?: readonly string[] | null;
  countries?: string | null;
  [field: string]: any;
};

export abstract class CommissionManagementPort {
  /**
   * The programmes the brand list may show, at most 200, sorted by
   * `offer_name_display` then `offer_name` (a missing value first): not
   * switched off (`disabled` is not true), not `rejected`, and from `source`
   * (`involve` and `optimise` when it is null), in the markets of
   * `countrySet`: head office reads every programme; a country set reads a
   * worldwide programme (`is_global`, or the `GLOBAL` or `INTERNATIONAL`
   * token) and one with a country of the set; an empty set reads none.
   */
  abstract findBrandRows(
    source: string | null,
    countrySet: AdminCountrySet,
  ): Promise<CommissionProgrammeRow[]>;

  /**
   * The programme whose `_id` is `id`, or null when none has it. An `id` the
   * store cannot read as an id is null too, and nothing is read.
   */
  abstract findProgramme(id: string): Promise<CommissionProgrammeRow | null>;

  /**
   * Save link: set `app_deeplink` to `deeplink` on the programme `id`. A
   * programme that is gone is not an error: nothing is written and nothing
   * says so (#6843 review L3, kept).
   */
  abstract saveAppLink(id: string, deeplink: string): Promise<void>;

  /**
   * Fee Structure's `system` percent for the Manual fee flag
   * (`manualFeeFlagPercent`): undefined while the switch is off, without a
   * Fee Structure store, or when the read fails (logged). Never rejects.
   */
  abstract manualFeePercent(): Promise<number | undefined>;

  /**
   * The programme `id` as the next `savePartnerRefresh` finds it, for the
   * Manual fee flag (`manualFeeFlagBefore`): its id, brand, source,
   * `offer_id` and the flag's fields. Null when `feePercent` is undefined
   * (nothing is read), when the programme is gone, or when the read fails
   * (logged). Never rejects.
   */
  abstract manualFeeBefore(
    id: string,
    feePercent: number | undefined,
  ): Promise<Record<string, unknown> | null>;

  /**
   * Get best rate: set exactly the keys of `patch` (the partner's fenced
   * refresh) on the programme `id`. A programme that is gone is not an
   * error: nothing is written and nothing says so.
   */
  abstract savePartnerRefresh(
    id: string,
    patch: Record<string, unknown>,
  ): Promise<void>;
}
