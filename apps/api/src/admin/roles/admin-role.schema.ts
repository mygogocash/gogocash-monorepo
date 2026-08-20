import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

const ADMIN_ROLE_COLLECTION = 'admin_roles';

@Schema({ timestamps: true, collection: ADMIN_ROLE_COLLECTION })
export class AdminRoleRecord {
  @Prop({ required: true, unique: true, trim: true })
  roleId: string;

  @Prop({ required: true, trim: true })
  label: string;

  @Prop({ type: String, default: '' })
  description: string;

  @Prop({ type: Boolean, required: true, default: false })
  system: boolean;

  @Prop({ type: [String], required: true, default: [] })
  permissions: string[];
}

export const AdminRoleRecordSchema =
  SchemaFactory.createForClass(AdminRoleRecord);
