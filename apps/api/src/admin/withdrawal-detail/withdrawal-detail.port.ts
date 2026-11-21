/**
 * WithdrawalDetailPort: the data-access port of `admin/withdrawal-detail`
 * (#6402 Part 6). `WithdrawalDetailService` reads the store only through it,
 * and `MongoWithdrawalDetailAdapter` is the MongoDB side. Every adapter runs
 * `withdrawal-detail.port.contract.ts`. Nothing here writes.
 *
 * Each method is one read the service sent before the move, call for call:
 * the withdrawal by its id, then the live companion of a parent withdrawal.
 * The withdrawals belong to `withdraw`; the admin module reads them here as
 * it did before the move (#6402 question 2, option A).
 *
 * No method returns a store type. An id from a caller is text: 24 hex
 * characters, in either case. In a row, an id held as an ObjectId crosses as
 * its 24 lower-case hex characters, anywhere inside the id fields (`_id`,
 * `id`, `user_id`, `parent_withdraw_id`); any other stored value crosses as
 * stored. A field the stored row lacks is absent (no default is filled in),
 * and one stored as null stays null.
 *
 * A store failure rejects: no method answers null for a database that is
 * down. No method throws at once (a read that cannot even be built rejects
 * too), and no method logs.
 */

/**
 * The fields of a withdrawal the detail reads: the service's scope, parent
 * and companion checks, and every field `adminV2WithdrawalDetail` reads
 * (with its fallbacks `id`, `created_at` and `updated_at`). The payout
 * details (account, name, phone, email, national id, address, slip, token)
 * are not among them, so they never leave the adapter.
 */
export const WITHDRAWAL_DETAIL_FIELDS = [
  '_id',
  'id',
  'user_id',
  'parent_withdraw_id',
  'market',
  'status',
  'method',
  'currency',
  'amount_total',
  'amount_net',
  'createdAt',
  'created_at',
  'updatedAt',
  'updated_at',
  'flagged',
  'rejection_code',
  'withdraw_mode',
  'payout_correction_fields',
  'payout_correction_expires_at',
] as const;

/** The fields that hold an id, and so cross with every ObjectId as text. */
export const WITHDRAWAL_DETAIL_ID_FIELDS = [
  '_id',
  'id',
  'user_id',
  'parent_withdraw_id',
] as const;

/**
 * One stored withdrawal, cut to `WITHDRAWAL_DETAIL_FIELDS`. `_id` is the
 * row's own id as text; each other field is present only when the stored row
 * holds it.
 */
export type WithdrawalDetailRow = {
  _id: string;
} & Partial<
  Record<Exclude<(typeof WITHDRAWAL_DETAIL_FIELDS)[number], '_id'>, unknown>
>;

/** A live companion as its read projects it: `amount_total`, when stored. */
export type WithdrawalCompanionRow = { amount_total?: unknown };

export abstract class WithdrawalDetailPort {
  /**
   * The withdrawal whose id is `id` (24 hex characters, in either case), or
   * null when none has it. A row whose own id is stored as text, not as an
   * ObjectId, is not found.
   */
  abstract findWithdrawal(id: string): Promise<WithdrawalDetailRow | null>;

  /**
   * One live companion of the withdrawal `parentId` (24 hex characters): a
   * withdrawal whose `parent_withdraw_id` is that id and whose MyCashback
   * void stamp (`mycashback_voided_at`) is missing or null. Null when there
   * is none. Which one, when several are live, is not promised.
   */
  abstract findLiveCompanion(
    parentId: string,
  ): Promise<WithdrawalCompanionRow | null>;
}
