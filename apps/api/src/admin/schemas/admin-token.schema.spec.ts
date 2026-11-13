import mongoose, { Types } from 'mongoose';

import { AdminTokenSchema } from './admin-token.schema';

/**
 * #2867: `adminId` is an ObjectId path. Declared with the bson `Types.ObjectId`
 * class it was Mixed under @nestjs/mongoose 12, so Mongoose cast no string id:
 * a filter or a write kept it a string, and a string never matches a stored
 * ObjectId.
 */
type PathType = {
  instance?: string;
  options?: { ref?: unknown; required?: unknown; index?: unknown };
};

function tokenModel(): mongoose.Model<Record<string, unknown>> {
  return (mongoose.models.AdminTokenSchemaSpec ??
    mongoose.model(
      'AdminTokenSchemaSpec',
      AdminTokenSchema,
      'admintokens',
    )) as unknown as mongoose.Model<Record<string, unknown>>;
}

function validToken(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    email: 'admin@example.com',
    tokenHash: 'hash-1',
    purpose: 'reset',
    expiresAt: new Date('2026-12-01T00:00:00.000Z'),
    ...extra,
  };
}

describe('#2867 AdminTokenSchema id paths', () => {
  describe('given the schema', () => {
    it('then adminId is an ObjectId path', () => {
      const type = AdminTokenSchema.path('adminId') as PathType | undefined;
      expect(type?.instance).toBe('ObjectId');
    });

    it('then adminId keeps its ref and index, and stays optional', () => {
      const type = AdminTokenSchema.path('adminId') as PathType;
      expect({
        ref: type.options?.ref,
        required: type.options?.required,
        index: type.options?.index,
      }).toEqual({ ref: 'UserAdmin', required: false, index: true });
    });
  });

  describe('given a hex string id in a filter', () => {
    it('then Mongoose casts it to an ObjectId', () => {
      const model = tokenModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model.find({ adminId: hex }).cast(model) as Record<
        string,
        unknown
      >;

      expect(cast.adminId).toBeInstanceOf(Types.ObjectId);
      expect(String(cast.adminId)).toBe(hex);
    });

    it('then it casts inside $or, the shape forgotPassword uses to clear old reset tokens', () => {
      const model = tokenModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model
        .deleteMany({
          purpose: 'reset',
          $or: [{ adminId: hex }, { email: 'admin@example.com' }],
        })
        .cast(model) as { $or: Array<Record<string, unknown>> };

      expect(cast.$or[0].adminId).toBeInstanceOf(Types.ObjectId);
      expect(String(cast.$or[0].adminId)).toBe(hex);
      expect(cast.$or[1]).toEqual({ email: 'admin@example.com' });
    });

    it('then a value that is not an id is a CastError, not a filter that matches nothing', () => {
      const model = tokenModel();

      for (const value of ['', 'not-an-id']) {
        expect(() => model.find({ adminId: value }).cast(model)).toThrow(
          mongoose.Error.CastError,
        );
      }
    });
  });

  describe('given a write', () => {
    it('then a hex string id is stored as an ObjectId, and the row validates', async () => {
      const model = tokenModel();
      const hex = new Types.ObjectId().toHexString();

      const row = new model(validToken({ adminId: hex, sessionVersion: 0 }));

      expect(row.get('adminId')).toBeInstanceOf(Types.ObjectId);
      expect(String(row.get('adminId'))).toBe(hex);
      await expect(row.validate()).resolves.toBeUndefined();
    });

    it('then an invite token, which carries no adminId, still validates', async () => {
      const model = tokenModel();

      const row = new model(validToken({ purpose: 'invite' }));

      expect(row.get('adminId')).toBeUndefined();
      await expect(row.validate()).resolves.toBeUndefined();
    });

    it('then a value that is not an id fails validation instead of being stored', async () => {
      const model = tokenModel();

      const row = new model(validToken({ adminId: 'not-an-id' }));
      const failure = await row.validate().then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(mongoose.Error.ValidationError);
      expect(
        (failure as mongoose.Error.ValidationError).errors.adminId,
      ).toBeInstanceOf(mongoose.Error.CastError);
    });
  });
});
