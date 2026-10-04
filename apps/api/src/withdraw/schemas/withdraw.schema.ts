import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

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
   * populated immediately. `"manual"` — custodial request (e.g. MiniPay), paid
   * externally, hash recorded via `PATCH /admin/withdraw/:id/mark-paid`.
   * `"solana_claim"` — Solana USDC rail (#2986): never marked paid by hand,
   * settled only by a finalized onchain receipt (`solana_claim_state`).
   * Default `"auto"` keeps every pre-existing record valid without a backfill.
   * The enum stays on one line: MONEY_FIELD_INVENTORY pins the lines below.
   */
  @Prop({ enum: ['auto', 'manual', 'solana_claim'], default: 'auto' })
  withdraw_mode: 'auto' | 'manual' | 'solana_claim';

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

  // ── Solana USDC payout rail (#2986, contract v0 §6.7) ─────────────────────
  //
  // Appended after every other field because MONEY_FIELD_INVENTORY pins the
  // line numbers above. All optional here: the rail's own validation makes
  // them required for `method: 'solana_usdc'`, and no other lane writes them.
  //
  // Base58 (addresses, signatures, blockhashes) is case-sensitive, so no path
  // below lowercases, uppercases or trims, and Solana values never go into
  // `tx_hash` or `address` (both lowercase, and `tx_hash` has a
  // case-insensitive unique index). u64 and bigint values are decimal
  // strings, never Numbers: `*_minor` in THB satang, `*_atomic` in USDC base
  // units (6 decimals).

  @Prop({ type: String, required: false, enum: ['devnet', 'mainnet'] })
  solana_cluster?: 'devnet' | 'mainnet';

  @Prop({ type: String, required: false })
  solana_genesis_hash?: string;

  @Prop({ type: String, required: false })
  solana_program_id?: string;

  @Prop({ type: String, required: false })
  solana_mint?: string;

  /** Vault PDA. */
  @Prop({ type: String, required: false })
  solana_vault?: string;

  @Prop({ type: String, required: false })
  solana_vault_token_account?: string;

  /** The member's wallet: the consent signer and the only payee. */
  @Prop({ type: String, required: false })
  solana_recipient?: string;

  /** Canonical USDC ATA of `solana_recipient`. */
  @Prop({ type: String, required: false })
  solana_recipient_token_account?: string;

  /** `findReceiptPda(vault, payout_id)`, written at creation. */
  @Prop({ type: String, required: false })
  solana_receipt_address?: string;

  /**
   * 32 CSPRNG bytes as lowercase hex, drawn at challenge time (§5.1).
   * Uppercase is rejected, never normalised. Write-once: `immutable` keeps a
   * saved row's value, and Mongoose strips it from update operators.
   */
  @Prop({
    type: String,
    required: false,
    match: /^[0-9a-f]{64}$/,
    immutable: true,
  })
  solana_payout_id?: string;

  /** USDC base units sent: a u64 decimal string, at least 1 (§5.5). */
  @Prop({
    type: String,
    required: false,
    match: /^[1-9][0-9]{0,19}$/,
    validate: {
      // `match` owns the format; this adds the `<= 2^64 - 1` bound.
      validator: (value: string) =>
        !/^[0-9]+$/.test(value) || BigInt(value) <= 18446744073709551615n,
      message: '{PATH} exceeds u64',
    },
  })
  solana_amount_atomic?: string;

  // §6.3 to §6.5: the THB side in satang, each a §6.1 decimal string.
  @Prop({ type: String, required: false, match: /^(0|[1-9][0-9]*)$/ })
  solana_requested_minor?: string;

  @Prop({ type: String, required: false, match: /^(0|[1-9][0-9]*)$/ })
  solana_fee_minor?: string;

  @Prop({ type: String, required: false, match: /^(0|[1-9][0-9]*)$/ })
  solana_fee_policy_minor?: string;

  @Prop({ type: String, required: false, match: /^(0|[1-9][0-9]*)$/ })
  solana_fee_floor_minor?: string;

  @Prop({ type: String, required: false, match: /^(0|[1-9][0-9]*)$/ })
  solana_net_minor?: string;

  @Prop({ type: String, required: false, match: /^(0|[1-9][0-9]*)$/ })
  solana_value_minor?: string;

  @Prop({ type: String, required: false, match: /^(0|[1-9][0-9]*)$/ })
  solana_deducted_minor?: string;

  @Prop({ type: String, required: false, match: /^(0|[1-9][0-9]*)$/ })
  solana_remainder_minor?: string;

  @Prop({
    type: String,
    required: false,
    enum: ['member_keeps_remainder', 'treasury_keeps_remainder'],
  })
  solana_dust_policy?: 'member_keeps_remainder' | 'treasury_keeps_remainder';

  // §6.6: the FX quote locked at the challenge. A ratio, not an amount, so it
  // stays out of MONEY_FIELD_INVENTORY.
  @Prop({ type: String, required: false })
  solana_fx_source?: string;

  @Prop({ type: String, required: false })
  solana_fx_raw?: string;

  /** Effective THB per 1 USD, times 10^8, as a decimal string. */
  @Prop({ type: String, required: false, match: /^(0|[1-9][0-9]*)$/ })
  solana_fx_thb_per_usd_e8?: string;

  @Prop({
    type: Number,
    required: false,
    min: 0,
    max: 10000,
    validate: Number.isSafeInteger,
  })
  solana_fx_spread_bps?: number;

  @Prop({ type: Date, required: false })
  solana_fx_as_of?: Date;

  @Prop({ type: Date, required: false })
  solana_fx_fetched_at?: Date;

  @Prop({ type: String, required: false, match: /^[0-9a-f]{24}$/ })
  solana_challenge_id?: string;

  /**
   * The exact signed message bytes (§4.8). The challenge is TTL-purged, so
   * this row is the durable consent evidence.
   */
  @Prop({ type: Buffer, required: false })
  solana_consent_message?: Buffer;

  /** The 64-byte Ed25519 signature, strict base58. */
  @Prop({ type: String, required: false })
  solana_consent_signature?: string;

  @Prop({ type: String, required: false, match: /^[0-9a-f]{32}$/ })
  solana_consent_nonce?: string;

  // Render inputs copied from the challenge (§4.5, §4.8), so the sender can
  // re-render the message after a config change.
  @Prop({ type: String, required: false })
  solana_consent_domain?: string;

  @Prop({ type: String, required: false })
  solana_consent_uri?: string;

  @Prop({ type: Number, required: false, validate: Number.isSafeInteger })
  solana_consent_issued_at_ms?: number;

  @Prop({ type: Number, required: false, validate: Number.isSafeInteger })
  solana_consent_expiration_ms?: number;

  /** Server time of the verified submit. */
  @Prop({ type: Date, required: false })
  solana_consented_at?: Date;

  @Prop({ type: Boolean, required: false })
  solana_ata_sponsored?: boolean;

  /** The rail's own state machine (§8); `status` follows it (§8.3). */
  @Prop({
    type: String,
    required: false,
    enum: [
      'reserved',
      'sending',
      'submitted',
      'finalized',
      'needs_review',
      'released',
    ],
  })
  solana_claim_state?:
    | 'reserved'
    | 'sending'
    | 'submitted'
    | 'finalized'
    | 'needs_review'
    | 'released';

  /**
   * `true` while the claim is non-terminal; UNSET (never `false`) once it is
   * terminal. `uniq_withdraw_solana_active_slot_per_user` covers only `true`,
   * which is what lets a member open a new claim after the last one ends.
   */
  @Prop({ type: Boolean, required: false })
  solana_slot_active?: boolean;

  /** Sender instance id holding the lease. */
  @Prop({ type: String, required: false })
  solana_lease_owner?: string;

  @Prop({ type: Date, required: false })
  solana_lease_until?: Date;

  @Prop({ type: Date, required: false })
  solana_next_attempt_at?: Date;

  /** Why a `reserved` row is waiting, e.g. `program_paused`, `day_cap`. */
  @Prop({ type: String, required: false })
  solana_hold_reason?: string;

  /** Why automation stopped, e.g. `receipt_mismatch`, `attempts_exhausted`. */
  @Prop({ type: String, required: false })
  solana_review_reason?: string;

  /**
   * Append-only: one element per signed transaction, persisted before it is
   * broadcast (§9.1). `default: undefined` because a Mongoose array would
   * otherwise default to `[]` and stamp itself onto every other lane's rows.
   */
  @Prop({
    type: [solanaAttemptSchema()],
    required: false,
    default: undefined,
  })
  solana_attempts?: SolanaWithdrawAttempt[];

  // The attempt budget defaults on Solana rows only. A plain default would
  // write these onto every new bank and EVM row, and onto legacy rows the
  // next time they are saved. Function defaults run after the constructor's
  // values are set, so `this.method` is already known here. Upserts and bulk
  // writes evaluate defaults with a Query or no `this` at all, so `this?.`
  // keeps them from throwing, and they never get the budget: a Solana row is
  // created through the model (§6.7), and a writer on any other path sets
  // both fields itself.
  /** Attempts allowed; an admin retry adds 5. */
  @Prop({
    type: Number,
    required: false,
    min: 1,
    validate: Number.isSafeInteger,
    default: function (this: { method?: string } | null) {
      return this?.method === 'solana_usdc' ? 5 : undefined;
    },
  })
  solana_attempt_limit?: number;

  /** Consecutive unsigned simulations classified `retry`; 5 means review. */
  @Prop({
    type: Number,
    required: false,
    min: 0,
    validate: Number.isSafeInteger,
    default: function (this: { method?: string } | null) {
      return this?.method === 'solana_usdc' ? 0 : undefined;
    },
  })
  solana_sim_retries?: number;

  /** Signature of the attempt that created the receipt. */
  @Prop({ type: String, required: false })
  solana_signature?: string;

  /** u64 slot as a decimal string. */
  @Prop({ type: String, required: false, match: /^(0|[1-9][0-9]*)$/ })
  solana_landed_slot?: string;

  @Prop({ type: Date, required: false })
  solana_finalized_at?: Date;

  /** The receipt was created by a transaction that is not one of ours. */
  @Prop({ type: Boolean, required: false })
  solana_landed_by_foreign_tx?: boolean;

  /** When the sender saw the receipt at `confirmed` (T5, §9.2 grace). */
  @Prop({ type: Date, required: false })
  solana_receipt_seen_at?: Date;

  /** Evidence that the payout can never land (§9.5); admin cancel only. */
  @Prop({ type: solanaReleaseProofSchema(), required: false })
  solana_release_proof?: SolanaReleaseProof;

  @Prop({ type: Date, required: false })
  solana_released_at?: Date;

  // ── Returned bank transfer (#3113) ─────────────────────────────────────────
  //
  // Appended last for the same MONEY_FIELD_INVENTORY reason as the Solana
  // block. Written only on `approved -> returned`, in the same atomic update
  // as the status. The member-facing ask reuses `payout_correction_fields` /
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
      authorization_request_hash: { $exists: true, $type: 'string', $gt: '' },
    },
  },
);
WithdrawSchema.index(
  { chain_record_chain_id: 1, chain_record_broadcast_hash: 1 },
  {
    name: 'uniq_withdraw_chain_broadcast_hash',
    unique: true,
    partialFilterExpression: {
      chain_record_chain_id: { $exists: true, $type: 'number' },
      chain_record_broadcast_hash: { $exists: true, $type: 'string', $gt: '' },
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
      idempotency_key: { $exists: true, $type: 'string', $gt: '' },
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

/**
 * #2986 — Solana USDC rail (contract v0 §6.8). Binary collation is explicit on
 * every index over a `solana_*` field: base58 is case-sensitive, so two values
 * that differ only in case are different wallets or signatures, and a
 * case-insensitive index would let one block, or match, the other (§5.5).
 * The server stores the binary collation as no collation, so `listIndexes`
 * echoes none: any checker that compares these indexes with a live one (the
 * money index migration, the #3044 index diff, SEC-11) must read an absent
 * collation as `{ locale: 'simple' }`, and any other locale as a mismatch.
 *
 * The four unique indexes are the last line of defence against a double
 * payout and are on the rail's required-index list (SEC-11), which looks them
 * up by name; E11000 is mapped by index name too, so the names are part of the
 * contract. Their partial filters match only Solana rows, so the build over the
 * existing collection indexes nothing. A unique multikey index does not stop a
 * duplicate signature inside one row's array; the sender's attempt CAS does.
 */
WithdrawSchema.index(
  { solana_payout_id: 1 },
  {
    name: 'uniq_withdraw_solana_payout_id',
    unique: true,
    collation: { locale: 'simple' },
    partialFilterExpression: {
      solana_payout_id: { $exists: true, $type: 'string', $gt: '' },
    },
  },
);
WithdrawSchema.index(
  { solana_signature: 1 },
  {
    name: 'uniq_withdraw_solana_signature',
    unique: true,
    collation: { locale: 'simple' },
    partialFilterExpression: {
      solana_signature: { $exists: true, $type: 'string', $gt: '' },
    },
  },
);
WithdrawSchema.index(
  { 'solana_attempts.signature': 1 },
  {
    name: 'uniq_withdraw_solana_attempt_signature',
    unique: true,
    collation: { locale: 'simple' },
    partialFilterExpression: {
      'solana_attempts.signature': { $exists: true },
    },
  },
);
/** One active Solana claim per member; `needs_review` keeps the slot (D-S3). */
WithdrawSchema.index(
  { user_id: 1, solana_slot_active: 1 },
  {
    name: 'uniq_withdraw_solana_active_slot_per_user',
    unique: true,
    collation: { locale: 'simple' },
    partialFilterExpression: { solana_slot_active: true },
  },
);
WithdrawSchema.index(
  { solana_recipient: 1 },
  {
    collation: { locale: 'simple' },
    partialFilterExpression: { solana_recipient: { $type: 'string' } },
  },
);
/** The sender's queue: `reserved` rows whose next attempt is due (§9.1). */
WithdrawSchema.index(
  { solana_claim_state: 1, solana_next_attempt_at: 1 },
  { collation: { locale: 'simple' } },
);

/** One `solana_attempts[]` element (§6.7, §9.1 step 6). */
export interface SolanaWithdrawAttempt {
  /** Strictly increasing, from 1. */
  n: number;
  /** First signature of the wire (the fee payer's), base58. */
  signature: string;
  blockhash: string;
  /** u64 decimal string, from the same `getLatestBlockhash` response. */
  last_valid_block_height: string;
  /** The `claim` argument: i64 Unix seconds. */
  expires_at: number;
  wire_base64: string;
  created_at: Date;
  broadcast_at?: Date | null;
  outcome:
    | 'persisted'
    | 'broadcast'
    | 'send_unknown'
    | 'preflight_rejected'
    | 'dead'
    | 'landed'
    | 'failed';
  error_code?: number | null;
  error_name?: string | null;
}

/** §9.5: what the release assessor proved before admin `cancel` (T15). */
export interface SolanaReleaseProof {
  assessed_at: Date;
  genesis_hash: string;
  /** u64 decimal strings. */
  finalized_slot: string;
  finalized_block_height: string;
  finalized_unix_timestamp: number;
  /** Absent when the row had no attempts. */
  max_last_valid_block_height?: string;
  max_expires_at?: number;
  signatures_checked: string[];
  receipt_absent_at_slot: string;
  /** A configured provider name, never the RPC URL (a secret). */
  rpc_provider_label: string;
  acknowledged_by: string;
  reason: string;
}

// The two subdocument schemas are function declarations, not consts: the
// decorators in `Withdraw` run while the class is being defined, before any
// const down here is initialised, and declarations are hoisted.

function solanaAttemptSchema(): MongooseSchema {
  return new MongooseSchema(
    {
      n: {
        type: Number,
        required: true,
        min: 1,
        validate: Number.isSafeInteger,
      },
      signature: { type: String, required: true },
      blockhash: { type: String, required: true },
      last_valid_block_height: {
        type: String,
        required: true,
        match: /^(0|[1-9][0-9]*)$/,
      },
      expires_at: {
        type: Number,
        required: true,
        validate: Number.isSafeInteger,
      },
      wire_base64: { type: String, required: true },
      created_at: { type: Date, required: true },
      broadcast_at: { type: Date, required: false },
      outcome: {
        type: String,
        required: true,
        enum: [
          'persisted',
          'broadcast',
          'send_unknown',
          'preflight_rejected',
          'dead',
          'landed',
          'failed',
        ],
      },
      error_code: { type: Number, required: false },
      error_name: { type: String, required: false },
    },
    { _id: false },
  );
}

function solanaReleaseProofSchema(): MongooseSchema {
  return new MongooseSchema(
    {
      assessed_at: { type: Date, required: true },
      genesis_hash: { type: String, required: true },
      finalized_slot: {
        type: String,
        required: true,
        match: /^(0|[1-9][0-9]*)$/,
      },
      finalized_block_height: {
        type: String,
        required: true,
        match: /^(0|[1-9][0-9]*)$/,
      },
      finalized_unix_timestamp: {
        type: Number,
        required: true,
        validate: Number.isSafeInteger,
      },
      max_last_valid_block_height: {
        type: String,
        required: false,
        match: /^(0|[1-9][0-9]*)$/,
      },
      max_expires_at: {
        type: Number,
        required: false,
        validate: Number.isSafeInteger,
      },
      signatures_checked: { type: [String], required: false },
      receipt_absent_at_slot: {
        type: String,
        required: true,
        match: /^(0|[1-9][0-9]*)$/,
      },
      rpc_provider_label: { type: String, required: true },
      acknowledged_by: { type: String, required: true },
      reason: { type: String, required: true },
    },
    { _id: false },
  );
}
