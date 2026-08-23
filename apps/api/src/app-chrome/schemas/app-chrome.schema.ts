import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import type { AppChromeSlot } from '@gogocash/contracts';

export type AppChromeEntryDocument = HydratedDocument<AppChromeEntry>;

/**
 * One admin decision: which destination does `slot` show in `market`?
 *
 * A row per (market, slot) rather than one document per market, so a later
 * v2 slot (a Profile row, a home banner) can be written without touching
 * the 4th-tab cell — two operators editing different slots cannot clobber
 * each other, and the activity row names one cell instead of a whole menu.
 *
 * An ABSENT row is not "hidden". It means no opinion has been recorded, and
 * `resolveAppChrome` applies the compiled default (Quest). That is what
 * makes an empty collection behave exactly like today's Thailand app.
 */
@Schema({ timestamps: false, collection: 'market_app_chrome' })
export class AppChromeEntry {
  /**
   * Uppercase ISO-2, one of the contract's WITHDRAW_MARKETS.
   *
   * No `index: true` here: the unique compound index below has the same
   * leading key, and declaring both would build two indexes for one field.
   */
  @Prop({ type: String, required: true })
  market: string;

  @Prop({ type: String, required: true })
  slot: AppChromeSlot;

  /** Closed enum per slot — see `isKnownChromeDestination`. */
  @Prop({ type: String, required: true })
  destination: string;

  @Prop({ type: Date, required: true })
  updated_at: Date;

  /** Admin user id, or `seed:app-chrome` for the first-boot VN/PH seed. */
  @Prop({ type: String, required: true })
  updated_by: string;
}

export const AppChromeEntrySchema =
  SchemaFactory.createForClass(AppChromeEntry);

/**
 * The (market, slot) pair IS the identity of the row, so the upsert path
 * must not be able to record two opinions for the same cell.
 */
AppChromeEntrySchema.index(
  { market: 1, slot: 1 },
  { unique: true, name: 'uniq_market_slot' },
);
