import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import type { AuthPlatform, AuthProviderId } from '@gogocash/contracts';

export type AuthProviderAvailabilityEntryDocument =
  HydratedDocument<AuthProviderAvailabilityEntry>;

/**
 * One admin decision: may `platform` offer `provider`?
 *
 * A row per pair rather than one document per platform, so a write touches only
 * the cell that changed — two admins editing different providers cannot clobber
 * each other, and the activity row names one cell instead of a whole matrix.
 *
 * An ABSENT row is not "disabled". It means no opinion has been recorded, and
 * the consumer falls back to its compiled default. That is what makes an empty
 * collection behave exactly like today's build.
 */
@Schema({ timestamps: false, collection: 'auth_provider_availability' })
export class AuthProviderAvailabilityEntry {
  @Prop({ type: String, required: true, index: true })
  platform: AuthPlatform;

  @Prop({ type: String, required: true, index: true })
  provider: AuthProviderId;

  /**
   * Launch market this opinion applies to (M2, SEA expansion). ABSENT means
   * the base matrix — exactly the rows that existed before markets, resolved
   * for every user. A market row overlays the base for that market's users
   * only (e.g. LINE off for VN while TH keeps it). Uppercase ISO-2.
   */
  @Prop({ type: String, required: false })
  market?: string;

  @Prop({ type: Boolean, required: true })
  enabled: boolean;

  @Prop({ type: Date, required: true })
  updated_at: Date;

  /** Admin user id from the JWT subject — see `requireAdminActor`. */
  @Prop({ type: String, required: true })
  updated_by: string;
}

export const AuthProviderAvailabilityEntrySchema = SchemaFactory.createForClass(
  AuthProviderAvailabilityEntry,
);

/**
 * The (platform, provider, market) triple IS the identity of the row, so the
 * upsert path must not be able to record two opinions for the same cell.
 * Base rows have no market field and index as null — still one base opinion
 * per pair. Production migration:
 * `scripts/migrate-auth-provider-availability-market-index.ts` drops the old
 * (platform, provider) unique index first; until it runs, inserting the first
 * market row on an existing pair fails with E11000 (fail-closed, base matrix
 * untouched).
 */
AuthProviderAvailabilityEntrySchema.index(
  { platform: 1, provider: 1, market: 1 },
  { unique: true, name: 'uniq_platform_provider_market' },
);
