import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

import {
  MAX_ADMIN_POINT_GRANT,
  MAX_ADMIN_POINT_NAME_LENGTH,
} from '../admin-point-grant';

export const ADMIN_POINT_GRANT_COLLECTION = 'admin_point_grants';

/**
 * The statuses, whens and failure reasons of the #6151 contract. Typed in
 * `packages/contracts` by #4970 S0; kept as literals here so this slice does
 * not stack on that branch. A parity spec joins them once S0 is on main.
 */
export const ADMIN_POINT_GRANT_STATUSES = [
  'scheduled',
  'waiting_approval',
  'given',
  'could_not_give',
  'cancelled',
] as const;
type AdminPointGrantStatus = (typeof ADMIN_POINT_GRANT_STATUSES)[number];

export const ADMIN_POINT_GRANT_WHEN_VALUES = ['later', 'approval'] as const;
type AdminPointGrantWhen = (typeof ADMIN_POINT_GRANT_WHEN_VALUES)[number];

export const ADMIN_POINT_GRANT_FAILURE_REASONS = [
  'account_closed',
  'account_disabled',
  'account_merged',
  'member_missing',
  'wallet_frozen',
  'missed_time',
  'own_account',
] as const;
type AdminPointGrantFailureReason =
  (typeof ADMIN_POINT_GRANT_FAILURE_REASONS)[number];

const COMMAND_KEY_MAX_LENGTH = 128;
const COMMAND_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;
const CANCEL_REASON_MAX_LENGTH = 200;

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/**
 * #4970 S1 (BE-13, contract #6151): a point grant an admin asked for, to be
 * given later (`when: 'later'`, at `give_at`) or after a second admin approves
 * (`when: 'approval'`). Statuses only move forward, to `given`,
 * `could_not_give` or `cancelled`; the ledger row exists only once the status
 * is `given` and is keyed by the grant id (`admin-point:grant:v1:<id>`).
 *
 * This slice stores nothing: no route, credit or cron reads or writes the
 * collection yet. `autoIndex: false`, the repo rule for a new collection: a
 * deploy never builds indexes. `ensureAdminPointGrantIndexes` builds them
 * before the first write, and `migrate:admin-point-grant-indexes` builds them
 * by hand. The collection is new and empty, so there is no backfill.
 */
@Schema({
  collection: ADMIN_POINT_GRANT_COLLECTION,
  autoIndex: false,
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
})
export class AdminPointGrant {
  @Prop({ required: true, type: String, enum: ADMIN_POINT_GRANT_STATUSES })
  status: AdminPointGrantStatus;

  @Prop({ required: true, type: String, enum: ADMIN_POINT_GRANT_WHEN_VALUES })
  when: AdminPointGrantWhen;

  /** Required for `later`, forbidden for `approval`. */
  @Prop({
    type: Date,
    required: [
      function (this: { when?: string }) {
        return this.when === 'later';
      },
      'give_at is required for later',
    ],
    validate: {
      validator(this: { when?: string }, value: unknown) {
        return this.when !== 'approval' || value == null;
      },
      message: 'give_at is forbidden for approval',
    },
  })
  give_at?: Date;

  /** The member it credits, resolved to exactly one member when asked. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true })
  user_id: Types.ObjectId;

  @Prop({
    required: true,
    type: String,
    trim: true,
    minlength: 1,
    maxlength: MAX_ADMIN_POINT_NAME_LENGTH,
    validate: {
      validator: (value: string) => !hasControlCharacter(value),
      message: 'point_name must not contain control characters',
    },
  })
  point_name: string;

  @Prop({
    required: true,
    type: Number,
    min: 1,
    max: MAX_ADMIN_POINT_GRANT,
    validate: {
      validator: (value: number) => Number.isSafeInteger(value),
      message: 'points must be a whole number',
    },
  })
  points: number;

  /** The namespaced ledger action, `admin_grant:<point_name>`. */
  @Prop({ required: true, type: String, trim: true })
  action: string;

  /** The command key (`Idempotency-Key`), unique across grants. */
  @Prop({
    required: true,
    type: String,
    minlength: 1,
    maxlength: COMMAND_KEY_MAX_LENGTH,
    match: COMMAND_KEY_PATTERN,
  })
  idempotency_key: string;

  @Prop({ required: true, type: String })
  asked_by: string;

  @Prop({ required: true, type: String })
  asked_by_name: string;

  @Prop({ type: String, required: false })
  approved_by?: string;

  @Prop({ type: String, required: false })
  approved_by_name?: string;

  @Prop({ type: Date, required: false })
  approved_at?: Date;

  @Prop({ type: String, required: false })
  cancelled_by?: string;

  @Prop({ type: String, required: false })
  cancelled_by_name?: string;

  @Prop({ type: Date, required: false })
  cancelled_at?: Date;

  @Prop({
    type: String,
    required: false,
    trim: true,
    maxlength: CANCEL_REASON_MAX_LENGTH,
  })
  cancel_reason?: string;

  /** Set on `could_not_give`. */
  @Prop({
    type: String,
    required: false,
    enum: ADMIN_POINT_GRANT_FAILURE_REASONS,
  })
  failure_reason?: AdminPointGrantFailureReason;

  /** Set once `given`: the points row it wrote. */
  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  ledger_point_id?: Types.ObjectId;

  @Prop({ type: String, required: false })
  lease_token?: string;

  @Prop({ type: Date, required: false })
  lease_expires_at?: Date;
}

export type AdminPointGrantIndex = {
  name: string;
  key: Record<string, 1 | -1>;
  unique?: true;
  partialFilterExpression?: Record<string, unknown>;
};

/**
 * The five indexes of the contract, the one list the schema, the model build
 * and the index script all read.
 */
export const ADMIN_POINT_GRANT_INDEXES: readonly AdminPointGrantIndex[] = [
  {
    name: 'uniq_admin_point_grant_command_key',
    key: { idempotency_key: 1 },
    unique: true,
  },
  {
    name: 'uniq_admin_point_grant_ledger',
    key: { ledger_point_id: 1 },
    unique: true,
    partialFilterExpression: { status: 'given' },
  },
  {
    name: 'admin_point_grant_due',
    key: { status: 1, give_at: 1, _id: 1 },
    partialFilterExpression: { status: 'scheduled' },
  },
  {
    name: 'admin_point_grant_list',
    key: { created_at: -1, _id: -1 },
  },
  {
    name: 'admin_point_grant_expiry',
    key: { created_at: 1, _id: 1 },
    partialFilterExpression: { status: 'waiting_approval' },
  },
];

export const AdminPointGrantSchema =
  SchemaFactory.createForClass(AdminPointGrant);

for (const index of ADMIN_POINT_GRANT_INDEXES) {
  AdminPointGrantSchema.index(
    { ...index.key },
    {
      name: index.name,
      ...(index.unique ? { unique: true } : {}),
      ...(index.partialFilterExpression
        ? { partialFilterExpression: { ...index.partialFilterExpression } }
        : {}),
    },
  );
}

const indexReady = new WeakMap<object, Promise<void>>();

/**
 * Builds the indexes once per model (the `ensureScheduledRewardIndexes`
 * pattern). Rejects when the build fails and the next call tries again, so
 * nothing is stored before the unique command key index exists.
 */
export async function ensureAdminPointGrantIndexes(model: {
  createIndexes(): Promise<void>;
}): Promise<void> {
  let ready = indexReady.get(model);
  if (!ready) {
    ready = model.createIndexes().then(() => undefined);
    indexReady.set(model, ready);
  }
  try {
    await ready;
  } catch (error) {
    indexReady.delete(model);
    throw error;
  }
}
