import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  PARTNER_STATUSES,
  VALUE_KINDS,
  VERIFICATION_MODES,
  type PartnerAction,
  type PartnerIdentityPrimary,
  type PartnerStatus,
  type ValueKind,
  type VerificationMode,
} from '../partner-program.contract';

export type PartnerAppDocument = HydratedDocument<PartnerApp>;

/**
 * Collection name for partner apps. Kept explicit so grep across the repo
 * finds the storage seam, and so a future rename can't quietly land under a
 * new Mongoose auto-pluralised name that would ship an empty collection.
 */
export const PARTNER_APP_COLLECTION = 'partner_apps';

/**
 * Identity model for a partner app — which stable identifier the partner's
 * payloads carry as the customer key. Persisted as an embedded doc so the
 * shape can grow (secondary_identifiers, fallback_identifiers, …) without a
 * schema-wide migration.
 */
@Schema({ _id: false })
export class PartnerIdentity {
  @Prop({
    type: String,
    required: true,
    enum: ['wallet_address', 'partner_user_id', 'phone_hash'],
  })
  primary: PartnerIdentityPrimary;
}

export const PartnerIdentitySchema =
  SchemaFactory.createForClass(PartnerIdentity);

/**
 * Embedded action doc. Mirrors PartnerAction from the runtime contract; the
 * canonicalizer in partner-program.contract.ts validates every write, so the
 * schema-level enum is a belt-and-braces catch for a hand-edited Mongo doc.
 */
@Schema({ _id: false })
export class PartnerActionDoc implements PartnerAction {
  @Prop({ type: String, required: true, trim: true })
  action_key: string;

  @Prop({ type: String, required: true, enum: [...VERIFICATION_MODES] })
  verification_mode: VerificationMode;

  @Prop({ type: Boolean, required: true, default: false })
  rank_bearing: boolean;

  @Prop({ type: String, required: true, enum: [...VALUE_KINDS] })
  value_kind: ValueKind;

  @Prop({ type: Number, required: true, min: 0, default: 0 })
  settlement_hold_hours: number;

  /**
   * Nullable rather than optional so an explicit "no cap" round-trips as a
   * stored `null` — an absent field would be indistinguishable from a stale
   * document that predates the field, which would let the API silently treat
   * capped and uncapped actions the same at read time.
   */
  @Prop({ type: Number, required: false, default: null, min: 1 })
  per_user_cap: number | null;

  @Prop({ type: Boolean, required: true, default: true })
  enabled: boolean;
}

export const PartnerActionDocSchema =
  SchemaFactory.createForClass(PartnerActionDoc);

/**
 * On-chain settlement config for a partner whose actions include chain_receipt.
 * Optional at the app level — a purely partner_attested partner never needs it
 * — and gated by the contract (rank-bearing requires chain_receipt) elsewhere.
 */
@Schema({ _id: false })
export class PartnerChainConfig {
  /**
   * EVM chain id the partner settles on (Celo mainnet = 42220, Alfajores =
   * 44787). Stored numeric so range queries work; string coercion is done at
   * the DTO seam.
   */
  @Prop({ type: Number, required: true, min: 0 })
  chain_id: number;

  /**
   * Minimum block confirmations we require before treating a chain receipt
   * as final. Zero is allowed for L2s with instant finality, but the money
   * path SHOULD set at least 1.
   */
  @Prop({ type: Number, required: true, min: 0, default: 1 })
  confirmations: number;

  /**
   * Case-insensitive contract addresses we accept as legitimate tokens for
   * amount_minor credits. An empty array means "accept none" — fail closed.
   */
  @Prop({ type: [String], required: true, default: [] })
  token_allowlist: string[];
}

export const PartnerChainConfigSchema =
  SchemaFactory.createForClass(PartnerChainConfig);

/**
 * Ingest-side rate limits. Encoded on the partner app rather than as a
 * global so a noisy partner cannot starve a well-behaved one, and so we can
 * tune per-partner without a redeploy.
 */
@Schema({ _id: false })
export class PartnerIngestLimits {
  /** Max event objects in a single batched ingest call. */
  @Prop({ type: Number, required: true, min: 1, default: 100 })
  max_batch: number;

  /** Hard cap on the raw request body size in bytes. */
  @Prop({ type: Number, required: true, min: 1, default: 262_144 })
  max_body_bytes: number;

  /**
   * How long we accept an event's client-supplied timestamp before treating
   * it as a replay and rejecting. 24h is generous; tighten later once we
   * know real partner latency distributions.
   */
  @Prop({ type: Number, required: true, min: 0, default: 24 })
  replay_window_hours: number;
}

export const PartnerIngestLimitsSchema =
  SchemaFactory.createForClass(PartnerIngestLimits);

/**
 * A partner app registered on the platform.
 *
 * `partner_key` is BOTH the API-facing slug and the unique index — treat it
 * as immutable once created (the service refuses to change it) so the
 * downstream ledger namespace `partnersoft:<partner_key>:` and the deeplink
 * `deeplink_key` stay stable across config edits.
 *
 * `autoIndex: false` matches the convention used elsewhere in the API for
 * high-volume collections; the unique index is declared explicitly below and
 * created by `npm run migrate:partner-indexes` (`partner-index.migration.ts`).
 * For a low-volume collection like `partner_apps` this mostly matters for
 * consistency — the same code path (explicit index declaration) is used
 * everywhere in the repo.
 */
@Schema({
  timestamps: true,
  collection: PARTNER_APP_COLLECTION,
  autoIndex: false,
})
export class PartnerApp {
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  partner_key: string;

  @Prop({
    type: String,
    required: true,
    enum: [...PARTNER_STATUSES],
    default: 'draft' as PartnerStatus,
  })
  status: PartnerStatus;

  /** Human-readable name shown in admin UI + partner-facing surfaces. */
  @Prop({ type: String, required: true, trim: true })
  display_name: string;

  @Prop({ type: PartnerIdentitySchema, required: true })
  identity: PartnerIdentity;

  /**
   * Free-form auth mode string (e.g. "hmac", "bearer"). Validated by the
   * partner controller / credential layer, not by the schema — new auth
   * mechanisms can be onboarded without a schema migration.
   */
  @Prop({ type: String, required: true, trim: true, default: 'hmac' })
  auth_mode: string;

  @Prop({ type: [PartnerActionDocSchema], required: true, default: [] })
  actions: PartnerActionDoc[];

  /**
   * Optional chain settlement config. Required in practice for partners
   * whose actions include any `chain_receipt` action — the service enforces
   * that pairing on write.
   */
  @Prop({ type: PartnerChainConfigSchema, required: false, default: null })
  chain_config?: PartnerChainConfig | null;

  @Prop({
    type: PartnerIngestLimitsSchema,
    required: true,
    default: () => ({}),
  })
  ingest_limits: PartnerIngestLimits;

  /** Deeplink prefix key the customer app resolves to open the partner. */
  @Prop({ type: String, required: true, trim: true })
  deeplink_key: string;

  /**
   * Optional platform-wide daily cap in points across all this partner's
   * actions. `null` = uncapped. Non-negative integer when set.
   */
  @Prop({ type: Number, required: false, default: null, min: 0 })
  daily_point_cap: number | null;

  /**
   * Monotonic revision, bumped on every save. Downstream ingest can use it
   * to detect a config change mid-flight without a full re-read.
   */
  @Prop({ type: Number, required: true, min: 0, default: 0 })
  config_revision: number;
}

export const PartnerAppSchema = SchemaFactory.createForClass(PartnerApp);

// `partner_key` is the slug the whole system uses to talk about a partner —
// unique index enforced at the DB level so a race between two admin creates
// cannot mint two apps under the same key.
PartnerAppSchema.index({ partner_key: 1 }, { unique: true });
PartnerAppSchema.index({ status: 1, partner_key: 1 });
