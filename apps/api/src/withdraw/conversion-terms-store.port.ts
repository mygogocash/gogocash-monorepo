import type { ConversionCapIdentity } from './conversion-offer-identity.util';

/**
 * The stored row a conversion payload was written to, as `storedRowFilter`
 * builds it: `{ conversion_id }` for a legacy Involve row, otherwise the
 * provider tuple (`source`, `provider_account`, `provider_conversion_id`).
 * Plain equality on each key, in that key order; never an operator.
 */
export type StoredConversionAddress = Readonly<Record<string, unknown>>;

/**
 * What the upsize stamp reads of the stored row, lean: `_id`, every
 * `CONVERSION_CAP_IDENTITY_FIELDS` field and every `UPSIZE_SNAPSHOT_FIELDS`
 * field, each as stored or absent when the row has none. No other field.
 */
export type UpsizeStampRow = ConversionCapIdentity & {
  _id?: unknown;
  upsize_snapshot_at?: unknown;
};

/** The upsize decision the stamp saves (`upsizeSnapshotFor`). */
export type UpsizeStampSnapshot = {
  upsize_window_matched: boolean;
  upsize_max_cap_snapshot?: number;
  upsize_snapshot_at: Date;
};

/**
 * What the purchase-terms stamp reads of the stored row, lean: `_id`,
 * `createdAt`, `offer_name`, `quest_synthetic_reward`, `catalog_currency`,
 * `catalog_policy_version`, `original_currency`, `currency`, every
 * `CONVERSION_CAP_IDENTITY_FIELDS` field and every
 * `PURCHASE_TERMS_SNAPSHOT_FIELDS` field, each as stored or absent when the
 * row has none. No other field.
 */
export type TermsStampRow = ConversionCapIdentity & {
  _id?: unknown;
  createdAt?: unknown;
  offer_name?: unknown;
  quest_synthetic_reward?: unknown;
  catalog_currency?: unknown;
  catalog_policy_version?: unknown;
  original_currency?: unknown;
  currency?: unknown;
  terms_fee_percent?: unknown;
  terms_max_cap?: unknown;
  terms_member_rate?: unknown;
  terms_snapshot_at?: unknown;
};

/** The terms the purchase-terms stamp saves (`buildPurchaseTermsSnapshot`). */
export type TermsStampSnapshot = {
  terms_fee_percent: number;
  terms_max_cap?: number;
  terms_member_rate?: number;
  terms_snapshot_at: Date;
};

/**
 * The Fee Structure singleton, lean and whole: every stored field as stored
 * (the stamp reads `system` and `max_cap`).
 */
export type FeeStructureRow = Readonly<Record<string, unknown>> & {
  system?: unknown;
  max_cap?: unknown;
};

/**
 * An offer row the member rate is read from, lean: `_id`, `offer_id`,
 * `source` and `commission_store`, each as stored or absent when the row has
 * none. No other field.
 */
export type MemberRateOfferRow = {
  _id?: unknown;
  offer_id?: unknown;
  source?: unknown;
  commission_store?: unknown;
};

/**
 * #6405 Part 34a, PR B: the conversion reads and writes of the two
 * once-only stamps that run after an ingest write: the upsize Max cap
 * decision (`stampUpsizeMaxCapSnapshot`, #2845) and the purchase terms
 * (`stampPurchaseTermsSnapshot`, #3106). Each method sends one command, with
 * no session: neither stamp runs in a transaction. A store error rejects
 * unchanged; nothing is caught, logged or retried here. The offer cap index
 * (`loadOfferMaxCapIndex`) and the brand-terms history stay on their own
 * readers. The cashback lock joins this port in PR C.
 */
export abstract class ConversionTermsStorePort {
  /**
   * The stored row at `address` with the upsize stamp's fields (see
   * `UpsizeStampRow`), or null when no row matches. The first match in the
   * store's order; there is no sort.
   */
  abstract readUpsizeRow(
    address: StoredConversionAddress,
  ): Promise<UpsizeStampRow | null>;

  /**
   * Sets the snapshot's fields on the row with `_id` `id`, only while that row
   * has no `upsize_window_matched`. True when one row changed; false when the
   * row is gone, already decided, or the write left it as it was. The same
   * write sets the row's `updatedAt` (the Conversion schema's timestamps);
   * nothing else is written.
   */
  abstract stampUpsizeOnce(
    id: unknown,
    snapshot: UpsizeStampSnapshot,
  ): Promise<boolean>;

  /**
   * The stored row at `address` with the purchase-terms stamp's fields (see
   * `TermsStampRow`), or null when no row matches. The first match in the
   * store's order; there is no sort.
   */
  abstract readTermsRow(
    address: StoredConversionAddress,
  ): Promise<TermsStampRow | null>;

  /**
   * The Fee Structure singleton as stored (the first row, no filter and no
   * sort), null when there is none, or undefined, with no command sent, when
   * the store was built without the FeeRate model.
   */
  abstract feeStructure(): Promise<FeeStructureRow | null | undefined>;

  /**
   * Every offer row whose `offer_id` is `offerId`, from any source, in the
   * store's order (no sort). An empty list when there is none.
   */
  abstract memberRateRows(offerId: number): Promise<MemberRateOfferRow[]>;

  /**
   * Sets the snapshot's fields on the row with `_id` `id`, only while that row
   * has no `terms_fee_percent`. True when one row changed; false when the row
   * is gone, already has terms, or the write left it as it was. The same
   * write sets the row's `updatedAt` (the Conversion schema's timestamps);
   * nothing else is written.
   */
  abstract stampTermsOnce(
    id: unknown,
    snapshot: TermsStampSnapshot,
  ): Promise<boolean>;
}
