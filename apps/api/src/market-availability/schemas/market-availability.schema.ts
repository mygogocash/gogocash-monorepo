import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MarketAvailabilityEntryDocument =
  HydratedDocument<MarketAvailabilityEntry>;

/**
 * One market's recorded state: is it open, and are its payouts running?
 *
 * A row per market rather than one settings document, so a write touches only
 * the market that changed — two operators closing different markets cannot
 * clobber each other, and the activity row names one market instead of a whole
 * table. Same reasoning as `auth_provider_availability`.
 *
 * An ABSENT row is not "closed and braked". It means no opinion has been
 * recorded, and `resolveMarketAvailability` applies the default that mirrors the
 * env behaviour this replaced: unlaunched (except the home market) with
 * withdrawals running. That is what makes an empty collection behave like a
 * pre-migration deploy instead of stopping every payout.
 */
@Schema({ timestamps: false, collection: 'market_availability' })
export class MarketAvailabilityEntry {
  /**
   * Uppercase ISO-2. Writes require a registered country.
   *
   * No `index: true` here on purpose: the unique index below has the SAME key
   * pattern, so declaring both builds two indexes for one field. Mongoose does
   * not warn about it either, because its duplicate check only fires when both
   * declarations are unnamed. (The sibling `auth_provider_availability` schema
   * can carry both because its unique index is compound.)
   */
  @Prop({ type: String, required: true })
  market: string;

  /** May accounts be placed in this market? */
  @Prop({ type: Boolean, required: false })
  launched?: boolean;

  /**
   * This market's withdrawal-intake brake. Absent leaves payouts RUNNING,
   * preserving `WITHDRAWAL_REQUESTS_ENABLED_<MARKET>` unset never pausing — a
   * missing row must never be able to stop a live market.
   */
  @Prop({ type: Boolean, required: false })
  withdrawals_enabled?: boolean;

  /**
   * Why this market is held (sanctions, counsel, ops). Informational for the
   * admin panel; resolution stays boolean-only (#2185 Phase 2b).
   */
  @Prop({ type: String, required: false })
  hold_reason?: string;

  @Prop({ type: Date, required: true })
  updated_at: Date;

  /** Admin user id from the JWT subject — see `requireAdminActor`. */
  @Prop({ type: String, required: true })
  updated_by: string;
}

export const MarketAvailabilityEntrySchema = SchemaFactory.createForClass(
  MarketAvailabilityEntry,
);

/**
 * The market IS the identity of the row, so the upsert path must not be able to
 * record two opinions for one market. `resolveMarketAvailability` survives a
 * duplicate by taking the last row, but a collection holding two rows for PH
 * would make the admin panel's display depend on document order.
 */
MarketAvailabilityEntrySchema.index(
  { market: 1 },
  { unique: true, name: 'uniq_market' },
);
