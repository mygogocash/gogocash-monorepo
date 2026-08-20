import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

const ADMIN_REGION_COLLECTION = 'admin_regions';

@Schema({ timestamps: true, collection: ADMIN_REGION_COLLECTION })
export class AdminRegion {
  @Prop({ required: true, unique: true, trim: true, lowercase: true })
  slug: string;

  @Prop({ required: true, trim: true })
  label: string;

  @Prop({ type: [String], required: true, default: [] })
  countryCodes: string[];
}

export const AdminRegionSchema = SchemaFactory.createForClass(AdminRegion);
