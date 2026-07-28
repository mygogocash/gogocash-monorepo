import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type PartnerCredentialDocument = HydratedDocument<PartnerCredential>;

export const PARTNER_CREDENTIAL_COLLECTION = 'partner_credentials';

export type PartnerCredentialEnv = 'sandbox' | 'live';
export type PartnerCredentialStatus = 'active' | 'revoked';

/**
 * A single API credential (id + secret) issued to a partner app.
 *
 * We store the shared secret as a scrypt hash + random salt (see
 * `PartnerCredentialService.issue`). The plaintext is returned ONCE at
 * issue-time; every subsequent verify compares against the stored hash.
 * A leaked Mongo dump therefore doesn't yield working credentials — the
 * same rule that governs admin passwords.
 *
 * Up to two credentials may sit in `status='active'` per (partner_key, env)
 * so an operator can rotate: issue the second one, cut traffic over, then
 * revoke the first without a gap. The active-count check lives in the
 * service, not the schema, because Mongoose doesn't cleanly express
 * "unique on (partner_key, env, status) with a max cardinality of 2".
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: false },
  collection: PARTNER_CREDENTIAL_COLLECTION,
  autoIndex: false,
})
export class PartnerCredential {
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  partner_key: string;

  /**
   * The public, client-carried credential id. Unique across the whole
   * collection: guard lookups happen by credential_id alone, so the same id
   * cannot be reused across environments without breaking that assumption.
   */
  @Prop({ type: String, required: true, trim: true })
  credential_id: string;

  @Prop({ type: String, required: true, enum: ['sandbox', 'live'] })
  env: PartnerCredentialEnv;

  /**
   * scrypt-derived hash of the shared secret. The `salt` is stored beside it
   * so we can re-derive at verify-time. Never expose over any API.
   */
  @Prop({ type: String, required: true, select: false })
  secret_hash: string;

  /** Base64url random salt used to derive `secret_hash`. Never exposed. */
  @Prop({ type: String, required: true, select: false })
  secret_salt: string;

  /**
   * Optional AES-GCM ciphertext of an HMAC signing secret, encrypted under
   * PARTNER_SIGNING_KEK. Format: `<iv_b64u>.<ciphertext_b64u>.<tag_b64u>`.
   * Absent for partners whose auth_mode does not require an HMAC secret.
   * The KEK is required to decrypt — a Mongo dump on its own is inert.
   */
  @Prop({ type: String, required: false, default: null, select: false })
  hmac_secret_encrypted?: string | null;

  @Prop({
    type: String,
    required: true,
    enum: ['active', 'revoked'],
    default: 'active',
  })
  status: PartnerCredentialStatus;

  /**
   * Timestamp of the most recent successful verify. Used by ops to spot
   * credentials that have gone cold before revoking them. Absent until the
   * first successful verify.
   */
  @Prop({ type: Date, required: false, default: null })
  last_used_at: Date | null;
}

export const PartnerCredentialSchema =
  SchemaFactory.createForClass(PartnerCredential);

// credential_id is the guard's primary lookup key — must be globally unique.
PartnerCredentialSchema.index({ credential_id: 1 }, { unique: true });
// Rotation view: "give me the active credentials for this partner in this env".
PartnerCredentialSchema.index({ partner_key: 1, env: 1, status: 1 });
