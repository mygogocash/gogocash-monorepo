import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  APP_OPEN_POPUP_DURATIONS,
  APP_OPEN_POPUP_PLATFORMS,
  MAX_APP_OPEN_POPUPS,
} from '../app-open-popup.contract';

export type AppOpenPopupSetDocument = HydratedDocument<AppOpenPopupSet>;

export const APP_OPEN_POPUP_SET_COLLECTION = 'app_open_popup_sets';

/**
 * The set is a singleton, keyed rather than "whatever findOne() returns first".
 *
 * The legacy `banners` collection relies on `findOne()` with no filter, so a
 * stray second document silently shadows the real one. A unique key makes the
 * upsert idempotent and the "which doc is live" question unambiguous.
 */
export const APP_OPEN_POPUP_SET_KEY = 'default';

/**
 * Field names are snake_case to match the sibling banner/offer collections
 * (see apps/api/src/offer/schemas/banner.schema.ts). The camelCase wire shape
 * lives in the contract; AppOpenPopupService owns the mapping in both
 * directions and is tested on it.
 */
@Schema({ _id: false })
export class AppOpenPopupItem {
  /** Contract `id`. Not `_id`: this is a client-visible, admin-stable handle. */
  @Prop({ required: true, trim: true })
  popup_id: string;

  @Prop({ required: true, min: 1, max: MAX_APP_OPEN_POPUPS })
  order: number;

  @Prop({ default: '' })
  image_desktop: string;

  @Prop({ default: '' })
  image_mobile: string;

  @Prop({ default: '' })
  link: string;

  @Prop({
    type: String,
    required: true,
    enum: [...APP_OPEN_POPUP_DURATIONS],
    default: '5',
  })
  duration: string;

  /** Inclusive first calendar day in the country timezone, `YYYY-MM-DD`. '' = no fixed start. */
  @Prop({ default: '' })
  start_date: string;

  @Prop({ default: true })
  end_forever: boolean;

  /** Inclusive last calendar day in the country timezone. '' when end_forever. */
  @Prop({ default: '' })
  end_date: string;

  @Prop({ default: true })
  enabled: boolean;

  /**
   * #5117 — platforms this popup may show on. Additive: rows saved before the
   * field existed have none and read as every platform (`toContract`), so no
   * migration is needed. The default gives a row cast without it the same
   * meaning.
   */
  @Prop({
    type: [{ type: String, enum: [...APP_OPEN_POPUP_PLATFORMS] }],
    default: () => [...APP_OPEN_POPUP_PLATFORMS],
  })
  platforms: string[];
}

export const AppOpenPopupItemSchema =
  SchemaFactory.createForClass(AppOpenPopupItem);

@Schema({ timestamps: true, collection: APP_OPEN_POPUP_SET_COLLECTION })
export class AppOpenPopupSet {
  @Prop({ required: true, unique: true, default: APP_OPEN_POPUP_SET_KEY })
  key: string;

  /**
   * Launch market this popup set belongs to. Absent = legacy TH singleton
   * (`key: 'default'`). Named-market docs use `key === market` (e.g. VN).
   * Do not default `'TH'`.
   */
  @Prop({ type: String, required: false })
  market?: string;

  @Prop({ type: [AppOpenPopupItemSchema], default: [] })
  popups: AppOpenPopupItem[];
}

export const AppOpenPopupSetSchema =
  SchemaFactory.createForClass(AppOpenPopupSet);
AppOpenPopupSetSchema.index(
  { market: 1 },
  { unique: true, sparse: true, name: 'uniq_app_open_popup_set_market' },
);
