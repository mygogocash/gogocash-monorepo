import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export type UserIdentityDocument = HydratedDocument<UserIdentity>;

/**
 * The unique contract enforced by the database on active identity ownership.
 *
 * The partial filter is load-bearing (NOT an optimisation): released rows
 * carry the same (provider, external_user_id) as the CURRENT owner would if
 * the identity is later re-attached, and a plain `unique: true` would refuse
 * the re-link. Restricting the index to `released: false` lets historical
 * releases sit in the collection as immutable audit rows without blocking a
 * legitimate new grant.
 */
export const USER_IDENTITY_UNIQUE_INDEX = {
  collection: 'user_identities',
  name: 'uniq_user_identity',
  key: { provider: 1, external_user_id: 1 },
  partialFilterExpression: { released: false },
} as const;

/**
 * `user_identities` (#1060 Phase 4) — the join table that eventually replaces
 * the scattered `User.address` / `User.id_line` / `User.id_telegram` identity
 * columns with one uniform, provider-tagged shape.
 *
 * Two properties make this safe to expand into without a destructive cutover:
 *
 * 1. Columns on `User` stay authoritative for reads while writes are
 *    dual-written here. Downstream readers migrate one path at a time; this
 *    collection just accrues the same fact as it already exists on `User`.
 *
 * 2. `released` toggles ownership without deleting the row. A wallet that
 *    changes hands leaves an immutable "released" row behind and a fresh
 *    `released: false` grant is inserted. That preserves an audit trail of
 *    which account controlled a given external identity at every point in
 *    time, without ever letting two accounts claim the same identity at the
 *    same time (see {@link USER_IDENTITY_UNIQUE_INDEX}).
 *
 *    One exception: account erasure deletes every row of the member, released
 *    ones too (#4644, `UserIdentityService.purgeForUser`). Those rows name the
 *    person's wallet, LINE, Telegram, Google or Facebook id next to an account
 *    that must no longer identify them.
 *
 * autoIndex is off so an API deployment cannot race the migration script
 * and try to build the unique index over unresolved duplicate pairs.
 */
@Schema({ timestamps: true, collection: 'user_identities', autoIndex: false })
export class UserIdentity {
  @Prop({ type: Types.ObjectId, required: true, ref: 'User' })
  user_id: Types.ObjectId;

  /**
   * Provider tag namespacing `external_user_id`. Free-form on purpose — the
   * manifest of accepted values lives in code (auth service dispatch) rather
   * than schema, so we can add providers without a migration.
   */
  @Prop({ type: String, required: true })
  provider: string;

  /**
   * The provider-owned identity string. Case sensitivity is provider-specific
   * (wallet addresses lowercased at the write seam, LINE ids left as issued),
   * so this field trusts the caller to canonicalise before writing.
   */
  @Prop({ type: String, required: true })
  external_user_id: string;

  /**
   * Live ownership flag. `false` = this row currently authorises `user_id`
   * on `(provider, external_user_id)`. `true` = a historical grant that has
   * been revoked and is retained for audit. The unique index only tracks
   * `released: false`, so releasing frees the pair for re-grant to another
   * user without deleting the record of the prior owner.
   */
  @Prop({ type: Boolean, required: true, default: false })
  released: boolean;

  /**
   * How the identity was proven at link time (e.g. `siwe` for MiniPay, or
   * absent for a legacy backfill row that inherited its truth from an
   * existing `User` column). Kept as free-form string so new verification
   * modes can be recorded without a schema change.
   */
  @Prop({ type: String, required: false })
  verified_by?: string;

  /**
   * Provider-specific extras that don't deserve their own field. `role` is
   * called out here because the partner-signer/account distinction (#1060
   * Phase 3) is expressed as an identity role, but the shape stays open so
   * later providers can record their own bookkeeping without a migration.
   */
  @Prop({ type: Object, required: false, default: {} })
  metadata?: Record<string, unknown> & { role?: 'signer' | 'account' };

  @Prop({ type: Date, required: false })
  linked_at?: Date;

  @Prop({ type: Date, required: false })
  released_at?: Date;
}

export const UserIdentitySchema = SchemaFactory.createForClass(UserIdentity);

UserIdentitySchema.index(USER_IDENTITY_UNIQUE_INDEX.key, {
  name: USER_IDENTITY_UNIQUE_INDEX.name,
  unique: true,
  partialFilterExpression: USER_IDENTITY_UNIQUE_INDEX.partialFilterExpression,
});

// A bounded scan for `listForUser`. Not unique — one member may hold many
// identities across providers, and released rows count too.
UserIdentitySchema.index({ user_id: 1 }, { name: 'user_identity_user_id' });
