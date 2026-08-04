import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import {
  BANNER_LINK_KINDS,
  DEFAULT_BANNER_LINK_KIND,
} from '../banner-destination.contract';

export type BannerDocument = HydratedDocument<Banner>;

/** Separate model/collection token for the All Brands directory carousel. */
export const ALL_BRAND_BANNER_MODEL = 'AllBrandBanner';
export const ALL_BRAND_BANNER_COLLECTION = 'all_brand_banners';

@Schema({ timestamps: true })
export class Banner {
  @Prop({ required: false })
  start_date: string;

  @Prop({ required: false })
  end_date: string;

  @Prop({ default: '' })
  link_1: string;

  @Prop({ default: '' })
  link_2: string;

  @Prop({ default: '' })
  link_3: string;

  @Prop({ default: '' })
  link_4: string;

  @Prop({ default: '' })
  link_5: string;

  /*
   * #1412 — how each slot's `link_N` should be read.
   *
   * `external` (the default) keeps `link_N` meaning what it has always meant: a
   * pasted URL, opened outside the app. `app` means `link_N` holds a destination
   * KEY from the shared registry, and the customer app routes to it in-place
   * instead of kicking the member out to `app.gogocash.co` in their browser.
   *
   * Additive and defaulted, so every banner already in the collection keeps its
   * exact current behaviour with no backfill: absent reads as `external`. The DTO
   * refuses `app` unless `link_N` is a key the app can actually route, so a
   * missing or wrong kind can never reinterpret a stored URL as a route.
   */
  @Prop({ default: DEFAULT_BANNER_LINK_KIND, enum: BANNER_LINK_KINDS })
  link_kind_1: string;

  @Prop({ default: DEFAULT_BANNER_LINK_KIND, enum: BANNER_LINK_KINDS })
  link_kind_2: string;

  @Prop({ default: DEFAULT_BANNER_LINK_KIND, enum: BANNER_LINK_KINDS })
  link_kind_3: string;

  @Prop({ default: DEFAULT_BANNER_LINK_KIND, enum: BANNER_LINK_KINDS })
  link_kind_4: string;

  @Prop({ default: DEFAULT_BANNER_LINK_KIND, enum: BANNER_LINK_KINDS })
  link_kind_5: string;

  @Prop({ required: false })
  image_1: string;

  @Prop({ required: false })
  image_2: string;

  @Prop({ required: false })
  image_3: string;

  @Prop({ required: false })
  image_4: string;

  @Prop({ required: false })
  image_5: string;

  @Prop({ required: false })
  enabled_1: boolean;

  @Prop({ required: false })
  enabled_2: boolean;

  @Prop({ required: false })
  enabled_3: boolean;

  @Prop({ required: false })
  enabled_4: boolean;

  @Prop({ required: false })
  enabled_5: boolean;

  @Prop({ required: false })
  start_date_1: string;

  @Prop({ required: false })
  start_date_2: string;

  @Prop({ required: false })
  start_date_3: string;

  @Prop({ required: false })
  start_date_4: string;

  @Prop({ required: false })
  start_date_5: string;

  @Prop({ required: false })
  end_date_1: string;

  @Prop({ required: false })
  end_date_2: string;

  @Prop({ required: false })
  end_date_3: string;

  @Prop({ required: false })
  end_date_4: string;

  @Prop({ required: false })
  end_date_5: string;
}

export const BannerSchema = SchemaFactory.createForClass(Banner);
