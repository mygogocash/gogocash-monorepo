import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  APP_OPEN_POPUP_DURATIONS,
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

  /** Inclusive first Asia/Bangkok day, `YYYY-MM-DD`. '' = no fixed start. */
  @Prop({ default: '' })
  start_date: string;

  @Prop({ default: true })
  end_forever: boolean;

  /** Inclusive last Asia/Bangkok day, `YYYY-MM-DD`. '' when end_forever. */
  @Prop({ default: '' })
  end_date: string;

  @Prop({ default: true })
  enabled: boolean;
}

export const AppOpenPopupItemSchema =
  SchemaFactory.createForClass(AppOpenPopupItem);

@Schema({ timestamps: true, collection: APP_OPEN_POPUP_SET_COLLECTION })
export class AppOpenPopupSet {
  @Prop({ required: true, unique: true, default: APP_OPEN_POPUP_SET_KEY })
  key: string;

  @Prop({ type: [AppOpenPopupItemSchema], default: [] })
  popups: AppOpenPopupItem[];
}

export const AppOpenPopupSetSchema =
  SchemaFactory.createForClass(AppOpenPopupSet);
