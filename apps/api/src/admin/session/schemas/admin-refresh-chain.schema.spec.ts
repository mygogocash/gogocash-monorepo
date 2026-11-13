import mongoose, { Types } from 'mongoose';

import { AdminRefreshChainSchema } from './admin-refresh-chain.schema';

/**
 * #2867: `admin_id` is an ObjectId path. Declared with the bson
 * `Types.ObjectId` class it was Mixed under @nestjs/mongoose 12, so Mongoose
 * cast no string id: a filter or a write kept it a string, and a string never
 * matches a stored ObjectId.
 */
type PathType = {
  instance?: string;
  options?: { required?: unknown; index?: unknown };
};

function chainModel(): mongoose.Model<Record<string, unknown>> {
  return (mongoose.models.AdminRefreshChainSchemaSpec ??
    mongoose.model(
      'AdminRefreshChainSchemaSpec',
      AdminRefreshChainSchema,
      'admin_refresh_chains',
    )) as unknown as mongoose.Model<Record<string, unknown>>;
}

function validChain(adminId: unknown): Record<string, unknown> {
  return {
    admin_id: adminId,
    chain_id: 'chain-1',
    session_channel: 'web',
    current_jti: 'jti-1',
    expires_at: new Date('2026-12-01T00:00:00.000Z'),
  };
}

describe('#2867 AdminRefreshChainSchema id paths', () => {
  describe('given the schema', () => {
    it('then admin_id is an ObjectId path', () => {
      const type = AdminRefreshChainSchema.path('admin_id') as
        PathType | undefined;
      expect(type?.instance).toBe('ObjectId');
    });

    it('then admin_id stays required and indexed', () => {
      const type = AdminRefreshChainSchema.path('admin_id') as PathType;
      expect({
        required: type.options?.required,
        index: type.options?.index,
      }).toEqual({ required: true, index: true });
    });
  });

  describe('given a hex string id in a filter', () => {
    it('then Mongoose casts it to an ObjectId', () => {
      const model = chainModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model.find({ admin_id: hex }).cast(model) as Record<
        string,
        unknown
      >;

      expect(cast.admin_id).toBeInstanceOf(Types.ObjectId);
      expect(String(cast.admin_id)).toBe(hex);
    });

    it('then a value that is not an id is a CastError, not a filter that matches nothing', () => {
      const model = chainModel();

      for (const value of ['', 'not-an-id']) {
        expect(() => model.find({ admin_id: value }).cast(model)).toThrow(
          mongoose.Error.CastError,
        );
      }
    });
  });

  describe('given a hex string id in a write', () => {
    it('then Mongoose stores an ObjectId, and the row validates', async () => {
      const model = chainModel();
      const hex = new Types.ObjectId().toHexString();

      const row = new model(validChain(hex));

      expect(row.get('admin_id')).toBeInstanceOf(Types.ObjectId);
      expect(String(row.get('admin_id'))).toBe(hex);
      await expect(row.validate()).resolves.toBeUndefined();
    });

    it('then a value that is not an id fails validation instead of being stored', async () => {
      const model = chainModel();

      const row = new model(validChain('not-an-id'));
      const failure = await row.validate().then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(mongoose.Error.ValidationError);
      expect(
        (failure as mongoose.Error.ValidationError).errors.admin_id,
      ).toBeInstanceOf(mongoose.Error.CastError);
    });
  });
});
