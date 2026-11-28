import { Schema, SchemaFactory } from '@nestjs/mongoose';

export const ADMIN_POINT_GRANT_COLLECTION = 'admin_point_grants';
export const ADMIN_POINT_GRANT_STATUSES: readonly string[] = [];
export const ADMIN_POINT_GRANT_WHEN_VALUES: readonly string[] = [];
export const ADMIN_POINT_GRANT_FAILURE_REASONS: readonly string[] = [];

export type AdminPointGrantIndex = {
  name: string;
  key: Record<string, 1 | -1>;
  unique?: true;
  partialFilterExpression?: Record<string, unknown>;
};

export const ADMIN_POINT_GRANT_INDEXES: readonly AdminPointGrantIndex[] = [];

@Schema({ collection: 'admin_point_grants' })
export class AdminPointGrant {}

export const AdminPointGrantSchema =
  SchemaFactory.createForClass(AdminPointGrant);

export async function ensureAdminPointGrantIndexes(model: {
  createIndexes(): Promise<void>;
}): Promise<void> {
  void model;
}
