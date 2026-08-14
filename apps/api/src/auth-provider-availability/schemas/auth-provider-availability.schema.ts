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
 * The pair IS the identity of the row, so the upsert path must not be able to
 * record two opinions for the same cell.
 */
AuthProviderAvailabilityEntrySchema.index(
  { platform: 1, provider: 1 },
  { unique: true },
);
