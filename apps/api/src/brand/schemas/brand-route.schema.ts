import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type BrandRouteDocument = HydratedDocument<BrandRoute>;

/**
 * An admin-authored country routing rule. It deliberately points at the
 * existing Offer integration rather than copying partner identifiers, so
 * conversion/postback references remain stable.
 */
@Schema({ collection: 'brand_routes', timestamps: true })
export class BrandRoute {
  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Brand',
    required: true,
    index: true,
  })
  brand_id!: Types.ObjectId;

  @Prop({
    type: MongooseSchema.Types.ObjectId,
    ref: 'Offer',
    required: true,
    index: true,
  })
  integration_id!: Types.ObjectId;

  @Prop({ required: true, trim: true, maxlength: 120 })
  country!: string;

  /** Lower numbers win; ties are made deterministic by route creation time. */
  @Prop({ required: true, min: 0, default: 100 })
  priority!: number;

  @Prop({ default: true })
  enabled!: boolean;
}

export const BrandRouteSchema = SchemaFactory.createForClass(BrandRoute);
BrandRouteSchema.set('autoIndex', false);

BrandRouteSchema.index(
  { brand_id: 1, country: 1, integration_id: 1 },
  { unique: true, name: 'brand_route_country_integration_unique' },
);
BrandRouteSchema.index(
  { brand_id: 1, country: 1, enabled: 1, priority: 1, createdAt: 1 },
  { name: 'brand_route_resolver_priority' },
);
