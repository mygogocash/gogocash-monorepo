/**
 * AdminOfferSavePort: the data-access port of the offer save methods of the
 * root file `admin/admin.service.ts` (#6402 Part 43): the brand page's save
 * (`updateOffer`, with its checks, its legacy and integrity writes and the
 * programme history) and the one-step accept of a partner currency
 * (`acceptOfferPartnerCurrency`), with the brand terms history both append
 * (`recordOfferTermsVersion`). `AdminService` makes these reads and writes
 * only through it, and `MongoAdminOfferSaveAdapter` is the MongoDB side; every
 * adapter runs `admin-offer-save.port.contract.ts`. The offer review (Part
 * 42) and the Fee Structure and Xtra shop reads the save shares stay on
 * `AdminOfferReviewPort`.
 *
 * Each method is one call the service sent before the move, call for call.
 * The programmes and the terms versions belong to other modules (`offer`,
 * `withdraw`); the admin service reads and writes them here as it did before
 * the move (#6402 question 2, option A). Who may read or write a programme,
 * what a save sets and every refusal are decided in the service and are not
 * changed here.
 *
 * Rows are plain objects (no document methods), with each value as the store
 * keeps it: an id stays the store's id (an ObjectId on MongoDB) and a date a
 * date. The service builds stored rows from them (a terms version's
 * `offer_ref` is the programme's `_id` as read, on a path the store does not
 * cast) and answers them over HTTP, so they keep the types they had before the
 * move. A read the service made lean answers the row as stored; a read it made
 * through the schema answers the schema's values (its defaults and casts). A
 * programme id given to the port is its 24 hex characters, in either case
 * (the service refuses any other id first), except where a method says it
 * takes the id as the admin sent it.
 *
 * Transactions: a write that runs inside the save's run and outside it takes
 * `tx: TransactionToken | null` (`null` is the write outside one); a read
 * that runs only inside the run takes `tx: TransactionToken`; a read that may
 * take part in a run takes `tx?`. A write with a token commits or aborts with
 * the run. A duplicate key a write meets inside a run rejects with
 * `DuplicateKeyError` and ends the run (#6557).
 *
 * Failures: a store failure rejects; no method answers null, an empty list or
 * a row for a database that is down. No method throws at once, and none logs.
 */
import type {
  AdminV2MaxCapCurrency,
  AdminV2PartnerCurrencyHeld,
} from '@gogocash/contracts';
import type { TransactionToken } from 'src/data-access/transaction.port';

/** A stored programme: plain, every field the read answers, each value as the store keeps it. */
export type ProgrammeRow = { readonly _id: unknown } & Readonly<
  Record<string, unknown>
>;

/**
 * What an edit of a programme writes: each field set, in the order the save
 * sends them, and whether it removes the programme's policy category.
 */
export type ProgrammeEdit = {
  readonly set: Readonly<Record<string, unknown>>;
  /** Removes `policy_category_id` (a raw category the assignment cleared). */
  readonly unsetPolicyCategory?: true;
};

/**
 * The one-step accept of a partner currency (#5438 slice 3): the held
 * currency and the caps typed again are written together, and the held
 * record cleared, only while the programme still has the currency, the two
 * caps and the held record the check read.
 */
export type PartnerCurrencyAccept = {
  /** The programme's 24 hex characters. */
  readonly programId: string;
  /** The programme's `currency` as the check read it; `undefined` when it had none. */
  readonly storedCurrency: unknown;
  /** Both caps as the check read them; `undefined` when the programme had none. */
  readonly storedCaps: {
    readonly max_cap: unknown;
    readonly upsize_max_cap: unknown;
  };
  /** The held record the check read. */
  readonly held: AdminV2PartnerCurrencyHeld;
  /** What the accept sets: the currency, the caps' currency and the caps typed again. */
  readonly write: {
    readonly currency: string;
    readonly cap_currency: AdminV2MaxCapCurrency;
    readonly max_cap?: number | null;
    readonly upsize_max_cap?: number | null;
  };
};

/** One brand terms version, as `offerTermsVersionRecord` builds it. */
export type OfferTermsVersionRecord = Readonly<Record<string, unknown>>;

export abstract class AdminOfferSavePort {
  /**
   * The programme of this id, every stored field as stored (`updateOffer`'s
   * market check). The id goes to the store as the admin sent it, and the
   * store reads it as an id: a text that cannot be one rejects. Null when no
   * programme has the id.
   */
  abstract programmeForMarkets(id: string): Promise<ProgrammeRow | null>;

  /** The programme's `_id` and `source`, as stored (the AccessTrade link check); null when none has the id. */
  abstract programmeSource(offerId: string): Promise<ProgrammeRow | null>;

  /**
   * The programme's `_id`, `currency`, `cap_currency`, `max_cap` and
   * `upsize_max_cap`, as stored (the caps' currency check); null when none
   * has the id.
   */
  abstract programmeCaps(offerId: string): Promise<ProgrammeRow | null>;

  /** The programme's `_id`, `upsize_max_cap` and `currency`, as stored (the upsize cap's currency check); null when none has the id. */
  abstract programmeUpsizeCap(offerId: string): Promise<ProgrammeRow | null>;

  /** The programme of this id, every stored field as stored (the partner currency accept's check); null when none has it. */
  abstract programmeToAccept(offerId: string): Promise<ProgrammeRow | null>;

  /**
   * The programme's `_id`, `brand_id`, names, `currency`, markets and the
   * programme history's audited fields, as stored (the history's before).
   * With a token it reads inside that run, from the run's snapshot. Null
   * when none has the id.
   */
  abstract programmeHistoryFields(
    offerId: string,
    tx?: TransactionToken,
  ): Promise<ProgrammeRow | null>;

  /**
   * The programme's `_id`, `source`, `offer_id`, `merchant_id`,
   * `tracking_link` and `merchant_domains`, as stored (the Shop now page
   * check); null when none has the id.
   */
  abstract programmeShopNowFields(
    offerId: string,
  ): Promise<ProgrammeRow | null>;

  /**
   * The fields the go-live checks of a save read, as stored: `_id`,
   * `status`, `disabled`, `extra_store`, `partner_availability`,
   * `cashback_allowed`, the markets, `commission_store`, `product_type`,
   * `source` and `tracking_link`. Null when none has the id.
   */
  abstract programmeGoLiveFields(offerId: string): Promise<ProgrammeRow | null>;

  /**
   * The fields the member-rate ceiling check reads, as stored: `_id`,
   * `source`, `offer_id`, `commission_store`, `commissions`,
   * `product_type`, `upsize_special_commission` and `upsize_product_types`.
   * Null when none has the id.
   */
  abstract programmeMemberRates(offerId: string): Promise<ProgrammeRow | null>;

  /**
   * The programme of this id as the offer schema reads it back, for an edit:
   * every stored field, with the schema's defaults for the paths the row
   * lacks and each value cast to its path's type, an empty object kept as
   * one. Null when none has the id.
   */
  abstract programmeToEdit(offerId: string): Promise<ProgrammeRow | null>;

  /**
   * The programme of this id, every stored field as stored, read inside the
   * run of `tx` (the images' cleanup reads what the write replaces). Null
   * when none has the id.
   */
  abstract programmeInRun(
    offerId: string,
    tx: TransactionToken,
  ): Promise<ProgrammeRow | null>;

  /**
   * The programme's `_id` and `categories`, as stored, read inside the run
   * of `tx` (the policy category assignment's raw category). Null when none
   * has the id.
   */
  abstract programmeCategories(
    offerId: string,
    tx: TransactionToken,
  ): Promise<ProgrammeRow | null>;

  /**
   * The programme of this id as the offer schema reads it back, read from
   * the primary (the durable image write's committed owner). Null when none
   * has the id.
   */
  abstract committedProgramme(offerId: string): Promise<ProgrammeRow | null>;

  /**
   * Sets the edit's fields on the programme of this id (and removes its
   * policy category when the edit says so), stamps `updatedAt`, and changes
   * no other field and no other programme. Answers the programme as written,
   * as the offer schema reads it back; null, and nothing is written, when no
   * programme has the id. With a token the write is part of that run.
   */
  abstract editProgramme(
    offerId: string,
    edit: ProgrammeEdit,
    tx: TransactionToken | null,
  ): Promise<ProgrammeRow | null>;

  /**
   * The partner currency accept's one write: sets the accept's currency, the
   * caps' currency and the caps typed again, removes the held record, stamps
   * `updatedAt`, and changes no other field and no other programme, only
   * while the programme still stores the `currency`, `max_cap` and
   * `upsize_max_cap` the check read (a value it lacked matches only a
   * missing or null field) and the held record's `currency` and `kept`.
   * Answers the programme as written, as stored. When the programme no
   * longer matches (another write moved first) or none has the id, nothing
   * is written and it rejects with the 409 PARTNER_CURRENCY_NOT_HELD. With a
   * token the write is part of that run.
   */
  abstract acceptPartnerCurrency(
    accept: PartnerCurrencyAccept,
    tx: TransactionToken | null,
  ): Promise<ProgrammeRow>;

  /**
   * Appends one brand terms version, as given. With a token it is part of
   * that run. Writes nothing when this adapter has no terms history store.
   */
  abstract addOfferTermsVersion(
    record: OfferTermsVersionRecord,
    tx: TransactionToken | null,
  ): Promise<void>;
}
