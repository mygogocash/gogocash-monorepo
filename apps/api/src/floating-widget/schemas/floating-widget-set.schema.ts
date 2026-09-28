import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema } from 'mongoose';
import {
  FLOATING_WIDGET_LABEL_MAX_LENGTH,
  FLOATING_WIDGET_LINK_KINDS,
  FLOATING_WIDGET_MOTIONS,
  FLOATING_WIDGET_PRIORITY_MAX,
  type FloatingWidgetAppearance,
  validateFloatingWidgetAppearance,
} from '@gogocash/contracts';

export const FLOATING_WIDGET_SET_COLLECTION = 'floating_widget_sets';

/**
 * One widget in a market's set. snake_case like the sibling
 * `app_open_popup_sets`; the camelCase wire shape lives in
 * `@gogocash/contracts` and `floating-widget.mapping.ts` owns the mapping.
 */
@Schema({ _id: false })
export class FloatingWidgetItem {
  @Prop({
    type: MongooseSchema.Types.Mixed,
    required: false,
    validate: (value: unknown) => validateFloatingWidgetAppearance(value).ok,
  })
  appearance?: FloatingWidgetAppearance | null;

  /** Contract `id` / `widgetId`: admin-stable, keys the app's saved position. */
  @Prop({ required: true, trim: true })
  widget_id: string;

  @Prop({ required: true })
  enabled: boolean;

  @Prop({ required: true, min: 0, max: FLOATING_WIDGET_PRIORITY_MAX })
  priority: number;

  @Prop({ required: true, maxlength: FLOATING_WIDGET_LABEL_MAX_LENGTH })
  label: string;

  @Prop({ required: true })
  image_static_url: string;

  @Prop({ type: String, default: null })
  image_animated_url: string | null;

  @Prop({ type: String, required: true, enum: [...FLOATING_WIDGET_MOTIONS] })
  motion: string;

  @Prop({
    type: String,
    required: true,
    enum: [...FLOATING_WIDGET_LINK_KINDS],
  })
  link_kind: string;

  /** A closed in-app destination key (`app`) or an https URL (`external`). */
  @Prop({ required: true })
  link: string;

  /** Absolute instants; the window is `[starts_at, ends_at)`. */
  @Prop({ type: Date, required: true })
  starts_at: Date;

  @Prop({ type: Date, required: true })
  ends_at: Date;
}

export const FloatingWidgetItemSchema =
  SchemaFactory.createForClass(FloatingWidgetItem);

/**
 * Per-market singleton, the `app_open_popup_sets` pattern: `key === market`
 * (ISO-2), so the upsert is idempotent and "which document is live" has one
 * answer. A new, empty collection, so autoIndex creating the two unique
 * indexes is safe (expand-only).
 */
@Schema({ timestamps: true, collection: FLOATING_WIDGET_SET_COLLECTION })
export class FloatingWidgetSet {
  @Prop({ required: true, unique: true })
  key: string;

  @Prop({ type: String, required: false })
  market?: string;

  @Prop({ type: [FloatingWidgetItemSchema], default: [] })
  widgets: FloatingWidgetItem[];
}

export const FloatingWidgetSetSchema =
  SchemaFactory.createForClass(FloatingWidgetSet);
FloatingWidgetSetSchema.index(
  { market: 1 },
  { unique: true, sparse: true, name: 'uniq_floating_widget_set_market' },
);
