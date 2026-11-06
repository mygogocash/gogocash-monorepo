import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * Money and attribution decisions made from the admin (#2889).
 *
 * Two collections, one job each:
 *
 * - `admin_money_operation_previews` — what the operator was SHOWN. An apply
 *   must name an unexpired preview made by the same admin for the same
 *   operation and parameters, so nothing is written that was not previewed.
 *   Expired previews are removed by a TTL index.
 * - `admin_money_operations` — what was DONE. `idempotency_key` is unique, so
 *   a double-click or a retried request replays the first result instead of
 *   acting twice. `lock_key` is unique while `status` is `running`, so two
 *   admins cannot run the same operation on the same target at once.
 *
 * The reviewer-facing audit (actor, before, after, reason) is ALSO written to
 * `admin_activity_events`, so it shows up in the existing Activity log.
 *
 * `autoIndex: false`, the repo rule: an API deploy never builds indexes. The
 * service creates these schemas' indexes with `createIndexes()` before its
 * first preview or apply and refuses to write until that succeeds, so the
 * unique fences always exist before they are relied on.
 */

export const ADMIN_MONEY_OPERATION_KINDS = [
  'held_conversion.release',
  'held_conversion.keep',
  'mycashback.adjudicate',
  'involve.refresh',
  // #4955: multi-partner / brand / ID-batch refresh (apply kill-switched).
  'partner.refresh',
  // #3103: give a held untagged Involve order the member who filed the claim.
  'conversion.claim_attach',
  // #5211: page 22's "Refresh these conversion IDs", up to 20 Involve IDs.
  'involve.reread_ids',
] as const;
export type AdminMoneyOperationKind =
  (typeof ADMIN_MONEY_OPERATION_KINDS)[number];

export const ADMIN_MONEY_PREVIEW_KINDS = [
  'held_conversion',
  'mycashback.adjudicate',
  'involve.refresh',
  'partner.refresh',
  'conversion.claim_attach',
  'involve.reread_ids',
] as const;
export type AdminMoneyPreviewKind = (typeof ADMIN_MONEY_PREVIEW_KINDS)[number];

@Schema({
  collection: 'admin_money_operation_previews',
  timestamps: true,
  autoIndex: false,
})
export class AdminMoneyOperationPreview {
  @Prop({ type: String, required: true, unique: true })
  token: string;

  @Prop({ type: String, required: true, enum: ADMIN_MONEY_PREVIEW_KINDS })
  kind: AdminMoneyPreviewKind;

  @Prop({ type: String, required: true })
  actor_id: string;

  /** Canonical JSON of the parameters the preview was made for. */
  @Prop({ type: String, required: true })
  params_key: string;

  /** Hash of the state the preview described; re-checked on apply. */
  @Prop({ type: String, required: true })
  state_hash: string;

  @Prop({ type: Object, required: true })
  summary: Record<string, unknown>;

  @Prop({ type: Date, required: true })
  expires_at: Date;
}

export const AdminMoneyOperationPreviewSchema = SchemaFactory.createForClass(
  AdminMoneyOperationPreview,
);
AdminMoneyOperationPreviewSchema.index(
  { expires_at: 1 },
  { expireAfterSeconds: 0, name: 'ttl_expires_at' },
);

export const ADMIN_MONEY_OPERATION_STATUSES = [
  'running',
  'completed',
  'refused',
  'failed',
  'abandoned',
] as const;
export type AdminMoneyOperationStatus =
  (typeof ADMIN_MONEY_OPERATION_STATUSES)[number];

@Schema({
  collection: 'admin_money_operations',
  timestamps: true,
  autoIndex: false,
})
export class AdminMoneyOperation {
  @Prop({ type: String, required: true, unique: true })
  idempotency_key: string;

  @Prop({ type: String, required: true, enum: ADMIN_MONEY_OPERATION_KINDS })
  operation: AdminMoneyOperationKind;

  /** One target at a time: `held:<conversion_id>`, `involve:<YYYY-MM>`, … */
  @Prop({ type: String, required: true })
  lock_key: string;

  @Prop({
    type: String,
    required: true,
    enum: ADMIN_MONEY_OPERATION_STATUSES,
  })
  status: AdminMoneyOperationStatus;

  @Prop({ type: String, required: true })
  actor_id: string;

  @Prop({ type: String, required: true })
  actor_label: string;

  @Prop({ type: String, required: true })
  reason: string;

  @Prop({ type: String, required: true })
  params_key: string;

  @Prop({ type: String, required: true })
  preview_token: string;

  @Prop({ type: Object, required: false })
  before?: Record<string, unknown>;

  @Prop({ type: Object, required: false })
  after?: Record<string, unknown>;

  @Prop({ type: Object, required: false })
  result?: Record<string, unknown>;

  /**
   * #5211 review M1: what a run has done so far, one entry per step as it
   * lands (the Involve re-read by ID pushes one row per ID). A run that stops
   * part-way keeps it, so its record says how far it got.
   */
  @Prop({ type: [Object], required: false })
  progress?: Record<string, unknown>[];

  @Prop({ type: String, required: false })
  error?: string;

  /**
   * #5211 review L2: how a run ended when it finished after it was ended as
   * stale (`abandoned`): its status, and its result, before and after or its
   * error, with its own `finished_at`. The run's `status` stays `abandoned`,
   * and its request id answers this outcome (#5211 follow-up L1).
   */
  @Prop({ type: Object, required: false })
  late_outcome?: Record<string, unknown>;

  @Prop({ type: Date, required: true })
  started_at: Date;

  @Prop({ type: Date, required: false })
  finished_at?: Date;
}

export const AdminMoneyOperationSchema =
  SchemaFactory.createForClass(AdminMoneyOperation);
AdminMoneyOperationSchema.index(
  { lock_key: 1 },
  {
    unique: true,
    name: 'uniq_running_lock_key',
    partialFilterExpression: { status: 'running' },
  },
);
AdminMoneyOperationSchema.index({ operation: 1, started_at: -1 });
