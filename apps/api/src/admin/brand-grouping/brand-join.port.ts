import type {
  AdminV2BrandJoinStatus,
  AdminV2BrandMatchPartner,
} from '@gogocash/contracts';

import type { TransactionToken } from 'src/data-access/transaction.port';

import type { BrandJoinProgramBefore } from './brand-join.schema';

/**
 * BrandJoinPort: the data-access port of `BrandJoinService` (#6402 Part 38),
 * Create brand's join of a partner link (our synced program row) into the
 * brand picked in each of its countries, with Undo (#5486 slice C). The
 * service reads and writes offers, brands, brand routes and join records only
 * through it; `MongoBrandJoinAdapter` is the MongoDB side, and every adapter
 * runs `brand-join.port.contract.ts`. The join calls none of the Involve
 * duplicate helpers (`involve-duplicate.ts`): it holds a campaign's other row
 * with its own `holdCampaignRow`.
 *
 * Each method is one query the service sent before the move, call for call
 * (same filter, projection, limit, options and chain). The two reads of a
 * join record by its id (Undo's first read and its race replay) were the same
 * query, so they are one method. Offers, brands and routes belong to other
 * modules; the join reads and writes them here as it did before the move
 * (#6402 question 2, option A). Who may join or undo what is decided in the
 * service and is not changed here.
 *
 * Rows: no store document and no BSON value crosses the port. An id leaves
 * as its text (24 lower-case hex characters for an ObjectId), wherever it sits
 * in a row, and every id the port takes is that text; dates stay dates and
 * every other stored value is answered as stored. A read answers the fields it
 * names and no other. A call given an id that is not an ObjectId's text (null
 * or missing, as a hand-edited record could hold it, a number, or malformed
 * text) rejects before it reaches the store.
 *
 * Transactions: a method that takes `tx: TransactionToken | null` runs inside
 * that transaction, or on its own when it gets `null` (the legacy world, where
 * the category-integrity switch is off and no transaction exists). Leaving the
 * token out is a type error. A method with no `tx` is a read outside any
 * transaction, or a put-back that only runs after a legacy failure.
 *
 * Failures: a store failure rejects; no method answers an empty list, `false`,
 * `0` or `null` for a database that is down. No method throws at once, and
 * none logs. `createJoin` is the only write a unique key can refuse: it
 * rejects with `DuplicateKeyError`, in a transaction (which ends it) and
 * outside one. Every other store error reaches the caller as the store threw
 * it.
 */

/** A stored offer or brand as a read selected it: the named fields, its ids as text. */
export type StoredRow = { readonly _id: string } & Readonly<
  Record<string, unknown>
>;
export type ProgramRow = StoredRow;
export type BrandRow = StoredRow;

export type JoinActorRow = { readonly id: string; readonly label: string };

/** A join record as stored: every field, its ids as text. */
export type JoinRow = {
  readonly _id: string;
  readonly request_id: string;
  readonly payload_hash: string;
  readonly partner: AdminV2BrandMatchPartner;
  readonly campaign_id: string;
  readonly program_id: string;
  readonly brand_id: string;
  readonly brand_name: string;
  readonly countries: readonly string[];
  readonly program_before: BrandJoinProgramBefore;
  readonly status: AdminV2BrandJoinStatus;
  readonly joined_by: JoinActorRow;
  readonly joined_at: Date;
  readonly undone_by?: JoinActorRow | null;
  readonly undone_at?: Date | null;
  readonly createdAt?: Date;
  readonly updatedAt?: Date;
  readonly __v?: number;
};

/** What a join stores: the record without the fields the store adds. */
export type NewJoin = Pick<
  JoinRow,
  | 'request_id'
  | 'payload_hash'
  | 'partner'
  | 'campaign_id'
  | 'program_id'
  | 'brand_id'
  | 'brand_name'
  | 'countries'
  | 'program_before'
  | 'status'
  | 'joined_by'
  | 'joined_at'
>;

/**
 * A program's state as a join or an Undo read it, which a guarded write
 * compares field by field: the program must still hold each value exactly.
 * A value the program had none of is `null` or left out, and matches a
 * program that has no such field or holds null in it (and nothing else: an
 * empty list is a value).
 */
export type ProgramStatus = {
  readonly status?: unknown;
  readonly disabled?: unknown;
};
export type ProgramAsRead = ProgramStatus & {
  readonly countries_iso?: unknown;
  readonly countries?: unknown;
  readonly is_global?: unknown;
};

export abstract class BrandJoinPort {
  // ---------------------------------------------------------------------
  // Reads outside a transaction
  // ---------------------------------------------------------------------

  /** The join record of this request id, whole, or null. The id is matched exactly. */
  abstract joinByRequest(requestId: string): Promise<JoinRow | null>;

  /**
   * The join record of this id, whole, or null. An id that cannot be an
   * ObjectId's rejects.
   */
  abstract joinById(joinId: string): Promise<JoinRow | null>;

  /**
   * The partner's synced rows of this campaign id, at most two, oldest (the
   * lowest id) first, with the fields a join reads: identity, holder,
   * countries, and the state Undo guards (`source`, `offer_id`, `offer_name`,
   * `offer_name_display`, `brand_id`, `countries`, `countries_iso`,
   * `is_global`, `status`, `disabled`). For Involve, a legacy row with no
   * source (none, or null) is one of the partner's rows too, as Find and the
   * brand match read Involve; for any other partner only its own rows are.
   */
  abstract campaignRows(
    partner: AdminV2BrandMatchPartner,
    campaignId: number,
  ): Promise<ProgramRow[]>;

  /**
   * The brand of this id with the fields a join checks (`brand_name`,
   * `is_global`, `default_country`, `disabled`, `switched_off`), or null. An
   * id that cannot be an ObjectId's rejects.
   */
  abstract brandById(brandId: string): Promise<BrandRow | null>;

  /**
   * The offers whose brand is this one, each once, in no promised order, with
   * their `countries` and `countries_iso`; none for a brand with none.
   */
  abstract programsOfBrand(brandId: string): Promise<ProgramRow[]>;

  /**
   * The offer of this id with the fields Undo checks and guards (`brand_id`,
   * `status`, `disabled`, `countries`, `countries_iso`, `is_global`), or null.
   */
  abstract programById(programId: string): Promise<ProgramRow | null>;

  // ---------------------------------------------------------------------
  // Reads inside the write unit
  // ---------------------------------------------------------------------

  /**
   * How many brand routes of this brand point at this program. In a
   * transaction the count sees the transaction's own writes.
   */
  abstract countRoutesToProgram(
    brandId: string,
    programId: string,
    tx: TransactionToken | null,
  ): Promise<number>;

  /**
   * The offer of this id with its `brand_id`, `status` and `disabled` only,
   * or null: what a refused Undo reads to say why. In a transaction it sees
   * the transaction's own writes.
   */
  abstract programState(
    programId: string,
    tx: TransactionToken | null,
  ): Promise<ProgramRow | null>;

  // ---------------------------------------------------------------------
  // Writes inside the write unit
  // ---------------------------------------------------------------------

  /**
   * Puts the program in the brand (its `brand_id`, and no other field of
   * ours), only while it is in no brand (no `brand_id`, or null) and still
   * holds every value of `asRead`. Answers whether the program matched.
   */
  abstract claimProgram(
    programId: string,
    brandId: string,
    asRead: ProgramAsRead,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Holds another row of the program's campaign: a write that matches only
   * while that row is in no brand (no `brand_id`, or null) and changes only
   * its `updatedAt`. Answers whether the row matched.
   */
  abstract holdCampaignRow(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Touches the brand (its `updatedAt`), only while it is not switched off
   * (`disabled` is anything but true). Answers whether the brand matched:
   * writing it makes a racing delete or switch-off conflict with the unit.
   */
  abstract touchLiveBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Stores the join record and answers its id. Rejects with
   * `DuplicateKeyError` when the store refuses it as a second record of one
   * request id (in a transaction that ends it).
   */
  abstract createJoin(
    record: NewJoin,
    tx: TransactionToken | null,
  ): Promise<string>;

  /**
   * Takes the program out of the brand (removes its `brand_id`), only while
   * it is still in that brand and still holds every value of `asRead`.
   * Answers whether the program matched.
   */
  abstract releaseProgram(
    programId: string,
    brandId: string,
    asRead: ProgramAsRead,
    tx: TransactionToken | null,
  ): Promise<boolean>;

  /**
   * Marks a joined record undone: its status, the admin and the time, only
   * while it is still joined. Answers the record as it is then, or null when
   * it was not joined (undone meanwhile, or gone), having written nothing.
   */
  abstract markJoinUndone(
    joinId: string,
    by: JoinActorRow,
    at: Date,
    tx: TransactionToken | null,
  ): Promise<JoinRow | null>;

  // ---------------------------------------------------------------------
  // Put-backs after a legacy failure (no transaction, so no token)
  // ---------------------------------------------------------------------

  /**
   * Takes the program back out of the brand a join put it in, only while it
   * is still in that brand and holds `status`'s values. Answers whether the
   * program matched.
   */
  abstract unclaimProgram(
    programId: string,
    brandId: string,
    status: ProgramStatus,
  ): Promise<boolean>;

  /** Deletes the join record of this id. Deletes no other. */
  abstract discardJoin(joinId: string): Promise<void>;

  /**
   * Puts the program back in the brand an Undo took it out of, only while it
   * is in no brand and holds `status`'s values. Answers whether the program
   * matched.
   */
  abstract reclaimProgram(
    programId: string,
    brandId: string,
    status: ProgramStatus,
  ): Promise<boolean>;

  /** Marks the join record joined again and removes who undid it and when. */
  abstract reopenJoin(joinId: string): Promise<void>;
}
