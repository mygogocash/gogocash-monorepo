import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

import {
  WITHDRAW_REJECTION_CODES,
  type WithdrawRejectionCode,
} from '../withdraw-rejection-code';

export type WithdrawDocument = HydratedDocument<Withdraw>;

// autoIndex stays ON here, deliberately, and so differs from
// `conversion.schema.ts`.
//
// It is tempting to stage this collection's indexes through
// `migrate-money-collection-indexes.ts` the way conversions are, so that no
// deployment starts an unscheduled build over live payout data. The reason not
// to: six of the indexes below are UNIQUE partial indexes, and they are what
// makes a duplicate payout impossible. autoIndex is currently their only
// creation path, so turning it off would mean a freshly provisioned
// environment silently comes up WITHOUT them — the invariant gone, and nothing
// saying so. An unscheduled build is a performance event and recoverable; a
// missing unique index on the money path is neither.
//
// Use the migration as the audit and readiness check instead — its default dry
// run reports ready | missing | conflict per index and exits non-zero on drift:
//   npm run migrate:money-collection-indexes
// Revisit only together with a deploy step that runs that migration before boot.
@Schema({ timestamps: true })
export class Withdraw {
  @Prop({ required: false, unique: false })
  address: string;

  @Prop({ required: false })
  account_number: string;

  @Prop({ required: false })
  account_name: string;

  @Prop({ required: false })
  bank_name: string;

  @Prop({ required: true })
  amount_total: number;

  @Prop({ required: true })
  amount_net: number;

  @Prop({ required: true, type: Number })
  percent_fee: number;

  /**
   * `pending | awaiting_payout_details | approved | paid | rejected`, plus the
   * legacy `completed` on rows written years ago. See `withdraw-status.ts` —
   * that module, not this comment, is the source of truth, and every money-path
   * predicate reads it.
   *
   * This comment used to read "pending, completed, rejected", a vocabulary no
   * runtime path has produced for a long time (#1351). It was not harmless: it
   * is the canonical description of the collection, so a reconciliation script
   * or manual fix written from it would stamp `completed` onto live rows —
   * a value that matched no balance-deduction filter (so the amount was offered
   * back to the customer as withdrawable) while the admin dashboard
   * simultaneously counted it as paid out.
   *
   * Deliberately left as an unconstrained `string` rather than gaining a Mongoose
   * `enum`: an enum would reject writes to EXISTING legacy rows, turning a
   * read-side reporting problem into a write-side outage on the money path.
   * Validation lives at the API boundary instead (`WITHDRAW_ADMIN_STATUSES`).
   */
  @Prop({ required: true })
  status: string;

  @Prop({ required: true })
  method: string; // metamask, coinbase, bank etc.

  @Prop({ lowercase: true, trim: true })
  tx_hash: string;

  @Prop()
  tx_hash_record: string;

  @Prop({ required: true, ref: 'User', type: Types.ObjectId })
  user_id: Types.ObjectId;

  @Prop({ required: true, type: [Number] })
  conversion_id: number[];

  @Prop({ required: true })
  currency: string; // USDC, ETH, BTC etc.

  @Prop({ required: false })
  slip_file: string;

  /**
   * #1890 — denormalised launch market (`TH | VN | PH | LA`), copied from
   * `user.market` at creation.
   *
   * Denormalised on purpose: the value is immutable per row (a payout settles
   * in the market it was requested in, even if the account later moves), and
   * the admin payout list is a hot paginated read that would otherwise need a
   * `$lookup` into `users` on every page just to offer a dropdown.
   *
   * Deliberately OPTIONAL with NO schema default. A default would stamp 'TH'
   * onto every legacy row the first time anything saved it, turning "unknown,
   * read as home market" into an asserted fact on the money path. Absent means
   * absent; the read side folds it into TH (`marketListFilterMatch`).
   */
  @Prop({ required: false, type: String, uppercase: true, trim: true })
  market?: string;

  @Prop({ required: false, ref: 'UserMyCashback', type: [Types.ObjectId] })
  mycashback_id: Types.ObjectId[];

  /**
   * When set, this companion row no longer settles against a MyCashback balance
   * (#810). `null`/absent means it still settles, so existing rows are unchanged.
   *
   * Voiding deliberately does NOT clear `mycashback_id`. An empty array is how
   * `checkWithdraw` selects GOGOCASH withdrawals (`mycashback_id: []`), so
   * emptying it would reclassify the companion and debit the customer's GoGoCash
   * balance instead — and `{mycashback_id: []}` matches only a literal empty
   * array, not a missing field, so the two states are not interchangeable.
   * Keeping the ids intact also preserves the audit trail and makes a void
   * reversible by unsetting this one field.
   */
  @Prop({ required: false, type: Date, default: null })
  mycashback_voided_at: Date | null;

  /** Free-text operator justification recorded alongside `mycashback_voided_at`. */
  @Prop({ required: false, type: String, default: null })
  mycashback_void_reason: string | null;

  /** Primary withdrawal that owns this internal MyCashback companion row. */
  @Prop({ required: false, ref: 'Withdraw', type: Types.ObjectId })
  parent_withdraw_id?: Types.ObjectId;

  /**
   * #2766 — snapshot of the MyCashback companion amount booked with this
   * parent. `0` means the request was GGC-only. A positive value is the amount
   * the matching MCB half MUST settle before this parent may be marked
   * complete. Absent on legacy rows written before the snapshot existed.
   */
  @Prop({ required: false, type: Number })
  mycashback_companion_amount?: number;

  @Prop({ required: false })
  rate: number;

  /** Customer command identity for safe HTTP retry of bank withdrawals. */
  @Prop({ required: false, trim: true, maxlength: 128 })
  idempotency_key?: string;

  /** Stable hash of the money effect bound to idempotency_key. */
  @Prop({ required: false, trim: true, lowercase: true, maxlength: 64 })
  idempotency_effect_hash?: string;

  /** Durable state machine for the post-reservation chain-record outbox. */
  @Prop({
    required: false,
    enum: ['reserved', 'processing', 'broadcast', 'recorded', 'failed'],
  })
  chain_record_state?:
    'reserved' | 'processing' | 'broadcast' | 'recorded' | 'failed';

  @Prop({ required: false, type: Number, min: 1 })
  chain_record_chain_id?: number;

  @Prop({ required: false, type: Date })
  chain_record_lease_until?: Date;

  @Prop({ required: false, trim: true, maxlength: 64 })
  chain_record_lease_owner?: string;

  @Prop({ required: false, type: Date })
  chain_record_confirmed_at?: Date;

  /** Transaction evidence captured immediately after broadcast, before mining. */
  @Prop({
    required: false,
    lowercase: true,
    trim: true,
    maxlength: 66,
    match: /^0x[0-9a-f]{64}$/,
  })
  chain_record_broadcast_hash?: string;

  @Prop({ required: false, type: Date })
  chain_record_broadcast_at?: Date;

  @Prop({ required: false, type: Number, min: 0, default: 0 })
  chain_record_attempts?: number;

  @Prop({ type: Boolean, default: false })
  flagged: boolean;

  @Prop({ type: String, required: false })
  flag_reason: string;

  /**
   * #1714 — admin-authored note, additive and separate on purpose.
   * `flag_reason` is machine-owned forensic data (quarantine causes like
   * amount_out_of_range): it is equality-matched by
   * applyPostbackIntegrityQuarantine and hashed into the provisional score's
   * source payload, so admin free text must never overwrite it.
   */
  @Prop({ type: String, required: false })
  admin_flag_reason: string;

  /**
   * #5305: who set the flag now on the row. `system`: every on-chain record
   * hold writes it beside `flagged` and `flag_reason` (`systemFlag`).
   * `admin`: an admin's Flag on a request that was not flagged. An admin's
   * Flag on a flagged request leaves it as it is, and Remove flag clears it.
   * A request flagged before #5305 has none; `flagSourceOf` reads that flag
   * from `flag_reason`. Admin-only, like `admin_flag_reason`
   * (`MEMBER_WITHDRAW_FIELDS` never lists it). No index.
   */
  @Prop({ type: String, required: false })
  flag_source?: string;

  /**
   * #5305: the `flagged` value the admin sent with `admin_flag_reason`, so a
   * note the flag has since moved past is not sent as the row's note
   * (`adminNoteIsCurrent`). Written only by the admin flag route.
   */
  @Prop({ type: Boolean, required: false })
  admin_flag_reason_flagged?: boolean;

  /**
   * Why an admin refused this withdrawal. Written only on the transition to
   * `rejected`, where the API requires it.
   *
   * Separate from `flag_reason` (machine-owned quarantine data) and from
   * `admin_flag_reason` (an admin note about a FLAGGED request): a rejection is
   * a different event from a flag, and folding them together would leave no way
   * to tell "refused because the account name did not match" from "flagged for
   * review" once both are just text on the same record.
   *
   * Admin-facing for now. Deliberately stored as its own field so the customer
   * app can surface it later without a migration — but operators are not yet
   * writing for customers, so nothing outside admin should render it until that
   * is a decision someone has actually made.
   */
  @Prop({ type: String, required: false })
  rejection_reason?: string;

  /**
   * Snapshot fields the member must correct before this reserved row is
   * payable again. Written only on the transition to
   * `awaiting_payout_details`. Admin names the fields; they never type the
   * replacement account number.
   */
  @Prop({ type: [String], required: false })
  payout_correction_fields?: string[];

  /** Customer-visible reason the identifiers need updating. */
  @Prop({ type: String, required: false })
  payout_correction_note?: string;

  @Prop({ type: Date, required: false })
  payout_correction_requested_at?: Date;

  @Prop({ type: String, required: false })
  payout_correction_requested_by?: string;

  /**
   * The deadline for an open payout-details request (#3473). Written only by
   * the daily expiry job: 15 days after its first tick for the ask, and cleared
   * by a fresh admin ask so the next tick sets a new one.
   */
  @Prop({ type: Date, required: false })
  payout_correction_expires_at?: Date;

  /**
   * When the deadline notice was sent. The expiry refuses unless this is set
   * and at least 15 days before the deadline.
   */
  @Prop({ type: Date, required: false })
  payout_correction_noticed_at?: Date;

  /**
   * When the day-12 reminder for the current deadline was claimed (#3473). The
   * daily job stamps it with a compare-and-set before it sends, so a rerun or a
   * restart never reminds twice. Cleared with the deadline, so a new deadline
   * gets a reminder of its own.
   */
  @Prop({ type: Date, required: false })
  payout_correction_reminded_at?: Date;

  /**
   * Why the system ended this request, when it did (#3473). Only the expiry job
   * sets it, always together with `status: 'rejected'`.
   */
  @Prop({
    type: String,
    enum: WITHDRAW_REJECTION_CODES,
    required: false,
  })
  rejection_code?: WithdrawRejectionCode;

  @Prop({ type: Date, required: false })
  payout_correction_corrected_at?: Date;

  /** Previous snapshot, kept so a correction is auditable. */
  @Prop({ type: String, required: false })
  payout_correction_previous_account_number?: string;

  @Prop({ type: String, required: false })
  payout_correction_previous_account_name?: string;

  @Prop({ type: String, required: false })
  payout_correction_previous_bank_name?: string;

  /**
   * `"auto"` (default) — user signed an on-chain tx themselves; `tx_hash` is
   * populated immediately. `"manual"` — user submitted a request from a
   * custodial context (e.g. MiniPay); admin sends the payout externally and
   * records the tx hash via `PATCH /admin/withdraw/:id/mark-paid`.
   *
   * Default `"auto"` keeps every pre-existing withdraw record valid without a
   * backfill migration.
   */
  @Prop({ type: String, enum: ['auto', 'manual'], default: 'auto' })
  withdraw_mode: 'auto' | 'manual';

  /**
   * Which chain the payout is on. Populated for manual requests
   * (currently always `"CELO"` for MiniPay). Left optional so the existing
   * auto flow is unchanged.
   */
  @Prop({ type: String, required: false })
  chain: string;

  /**
   * Expiry of a spendable EIP-712 withdrawal authorization. Signature rows
   * remain balance reservations until their post-expiry chain reconciliation
   * proves that the authorization was unused.
   */
  @Prop({ type: Date, required: false })
  authorization_expires_at?: Date;

  @Prop({
    type: String,
    required: false,
    enum: [
      'issued',
      'expired_unverified',
      'submitted',
      'executed_unclaimed',
      'released',
    ],
  })
  authorization_state?:
    | 'issued'
    | 'expired_unverified'
    | 'submitted'
    | 'executed_unclaimed'
    | 'released';

  @Prop({ type: String, required: false, lowercase: true, trim: true })
  authorization_request_hash?: string;

  @Prop({ type: String, required: false, trim: true })
  authorization_signature?: string;

  @Prop({ type: String, required: false, trim: true })
  authorization_amount_atomic?: string;

  @Prop({ type: String, required: false, lowercase: true, trim: true })
  authorization_conversion_hash?: string;

  @Prop({ type: Number, required: false, min: 1 })
  authorization_chain_id?: number;

  @Prop({ type: String, required: false, lowercase: true, trim: true })
  authorization_contract?: string;

  @Prop({ type: Boolean, required: false })
  authorization_slot_active?: boolean;

  /** Admin user id who marked the manual request paid. */
  @Prop({ type: String, required: false })
  paid_by: string;

  @Prop({ type: Date, required: false })
  paid_at: Date;

  /**
   * Admin user id who approved a pending withdrawal (V-2b). On-chain withdrawals
   * are now created as `pending` and an admin confirms the on-chain settlement
   * here, instead of the client self-approving via a tx_hash.
   */
  @Prop({ type: String, required: false })
  approved_by: string;

  @Prop({ type: Date, required: false })
  approved_at: Date;

  /** Flat withdraw fee before coupon discount (server-computed). */
  @Prop({ type: Number, required: false, min: 0 })
  withdraw_fee_base?: number;

  @Prop({ type: Number, required: false, min: 0 })
  withdraw_fee_discount?: number;

  @Prop({ type: Number, required: false, min: 0 })
  withdraw_fee_final?: number;

  /** GoGoPass fee benefit snapshot; the scarce slot lives in its own ledger. */
  @Prop({ type: Number, required: false, min: 0, max: 20 })
  gogopass_fee_waiver?: number;

  @Prop({ type: Date, required: false })
  gogopass_benefit_period_start?: Date;

  @Prop({ type: Date, required: false })
  gogopass_benefit_period_end?: Date;

  @Prop({ type: Number, required: false, min: 1, max: 2 })
  gogopass_benefit_slot?: number;

  @Prop({
    type: Types.ObjectId,
    ref: 'WithdrawFeeCoupon',
    required: false,
  })
  coupon_id?: Types.ObjectId;

  @Prop({ type: String, required: false, uppercase: true, trim: true })
  coupon_code?: string;

  /**
   * #3113 decision 17: true on the one payout filed when the member asked to
   * delete their account. Its fee is waived (`withdraw_fee_final: 0`), and this
   * flag is the reason. Absent on every other withdrawal.
   */
  @Prop({ type: Boolean, required: false })
  account_closure_payout?: boolean;

  // ── Returned bank transfer (#3113) ─────────────────────────────────────────
  //
  // Written only on `approved -> returned`, in the same atomic update as the
  // status. The member-facing ask reuses `payout_correction_fields` /
  // `payout_correction_note`.

  /** When an admin recorded that the bank sent the transfer back. */
  @Prop({ type: Date, required: false })
  returned_at?: Date;

  /** Admin user id who recorded the return. */
  @Prop({ type: String, required: false })
  returned_by?: string;

  /**
   * Why the bank returned it. Admin-only, like `rejection_reason`, and hidden
   * from every default query (`select: false`) so no member-facing read can
   * return it; admin reads opt in with `+return_reason`.
   */
  @Prop({ type: String, required: false, select: false })
  return_reason?: string;

  /** Stored bank evidence of the return. Admin-only, `select: false`. */
  @Prop({ type: String, required: false, select: false })
  return_evidence_file?: string;

  /**
   * When the member corrected the payout details this return asked for.
   * Until then the returned account cannot receive a new bank withdrawal.
   */
  @Prop({ type: Date, required: false })
  return_fixed_at?: Date;

  // 3-working-day payout clock (#3113). Written only through
  // `withdrawSlaPauseFields`, in the same update as the status change.

  /**
   * When this row began waiting in `awaiting_payout_details`; null once it
   * stopped. The clock does not run while the member owes us bank details.
   */
  @Prop({ type: Date, required: false })
  sla_paused_at?: Date | null;

  /**
   * Thai bank working days spent in `awaiting_payout_details`, summed over
   * every wait that has ended. Absent on rows that have not finished a wait
   * since #3113.
   */
  @Prop({ type: Number, required: false, min: 0 })
  sla_paused_bank_days?: number;

  // Payout wallet check (#4661). Written once, when a manual MiniPay request
  // is created, and never changed. Absent on rows created before #4661 and on
  // every other kind of withdrawal.

  /**
   * True when `address` is not the account's MiniPay sign-in wallet
   * (`provenPayoutWallet`, #4655), including an account that does not sign
   * in with a MiniPay wallet; false when it is. The admin flags true rows.
   */
  @Prop({ type: Boolean, required: false })
  payout_address_differs_from_signin_wallet?: boolean;

  /**
   * How the member proved it was them before naming that other wallet: the
   * method of the spent `payout_wallet` proof (REAUTH_PROOF_METHODS, #4417).
   */
  @Prop({ type: String, required: false })
  payout_wallet_step_up_method?: string;

  /**
   * Set together with `payout_wallet_step_up_method`. Before this time
   * `markWithdrawPaid` refuses the row (409 `PAYOUT_WALLET_COOLDOWN`).
   */
  @Prop({ type: Date, required: false })
  payout_wallet_cooldown_ends_at?: Date;
}

export const WithdrawSchema = SchemaFactory.createForClass(Withdraw);

/** Supports the admin "Pending manual" filter in O(log n). */
WithdrawSchema.index({ withdraw_mode: 1, status: 1 });
/**
 * Newest-first pending list for the admin notification inbox
 * (`GET /admin/notifications`). No existing index leads on `status` alone, so
 * without this the bell collscans the money collection on every poll.
 */
WithdrawSchema.index({ status: 1, createdAt: -1 });
WithdrawSchema.index({ parent_withdraw_id: 1, status: 1 });
/**
 * #1890 — the market-scoped admin payout list. Leads on `market` because that
 * is the equality term, then `status` (the other dropdown) and `createdAt` for
 * the newest-first sort, so a scoped page is an index scan rather than a
 * collscan over the whole money collection.
 */
WithdrawSchema.index({ market: 1, status: 1, createdAt: -1 });
WithdrawSchema.index({ chain_record_state: 1, chain_record_lease_until: 1 });
WithdrawSchema.index({
  user_id: 1,
  method: 1,
  status: 1,
  authorization_expires_at: 1,
});
WithdrawSchema.index(
  { user_id: 1 },
  {
    name: 'uniq_active_withdraw_authorization_per_user',
    unique: true,
    partialFilterExpression: { authorization_slot_active: true },
  },
);
WithdrawSchema.index(
  { user_id: 1, authorization_request_hash: 1 },
  {
    name: 'uniq_withdraw_authorization_request',
    unique: true,
    partialFilterExpression: {
      authorization_request_hash: {
        $exists: true,
        $type: 'string',
        $gt: '',
      },
    },
  },
);
WithdrawSchema.index(
  { chain_record_chain_id: 1, chain_record_broadcast_hash: 1 },
  {
    name: 'uniq_withdraw_chain_broadcast_hash',
    unique: true,
    partialFilterExpression: {
      chain_record_chain_id: {
        $exists: true,
        $type: 'number',
      },
      chain_record_broadcast_hash: {
        $exists: true,
        $type: 'string',
        $gt: '',
      },
    },
  },
);

/**
 * Enforces uniqueness of on-chain tx hashes **only when populated**. Legacy
 * rows (and any manual request still in `pending`) keep `tx_hash: ''` which
 * the partial filter excludes, so the index doesn't reject empties.
 */
WithdrawSchema.index(
  { tx_hash: 1 },
  {
    name: 'uniq_withdraw_tx_hash_ci',
    unique: true,
    collation: { locale: 'en', strength: 2 },
    partialFilterExpression: {
      tx_hash: { $exists: true, $type: 'string', $gt: '' },
    },
  },
);

/** One durable bank-withdraw command per customer key. */
WithdrawSchema.index(
  { user_id: 1, idempotency_key: 1 },
  {
    name: 'uniq_withdraw_user_idempotency_key',
    unique: true,
    partialFilterExpression: {
      idempotency_key: {
        $exists: true,
        $type: 'string',
        $gt: '',
      },
    },
  },
);

/**
 * Guarantees at most one `pending` manual request per user at the DB layer,
 * closing the check-then-create race in `createManualWithdrawRequest`. The
 * partial filter means rows in other states (paid/rejected/approved) don't
 * collide and only manual-mode rows are constrained.
 */
WithdrawSchema.index(
  { user_id: 1, withdraw_mode: 1, status: 1 },
  {
    unique: true,
    partialFilterExpression: {
      withdraw_mode: 'manual',
      status: 'pending',
    },
  },
);
