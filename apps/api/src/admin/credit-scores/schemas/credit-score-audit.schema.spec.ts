import mongoose, { Types } from 'mongoose';

import { CreditScoreAuditSchema } from './credit-score-audit.schema';

/**
 * #2867: `user_id` is an ObjectId path. Declared with the bson
 * `Types.ObjectId` class it was Mixed under @nestjs/mongoose 12, so Mongoose
 * cast no string id: a filter or a write kept it a string, and a string never
 * matches a stored ObjectId.
 */
type PathType = {
  instance?: string;
  options?: Record<string, unknown>;
};

function auditModel(): mongoose.Model<Record<string, unknown>> {
  return (mongoose.models.CreditScoreAuditSchemaSpec ??
    mongoose.model(
      'CreditScoreAuditSchemaSpec',
      CreditScoreAuditSchema,
      'creditscoreaudits',
    )) as unknown as mongoose.Model<Record<string, unknown>>;
}

function validAudit(userId: unknown): Record<string, unknown> {
  return {
    user_id: userId,
    previous_score: 690,
    new_score: 700,
    previous_tier: 'Silver',
    new_tier: 'Silver',
    change_type: 'manual_override',
    reason: 'goodwill',
  };
}

describe('#2867 CreditScoreAuditSchema id paths', () => {
  describe('given the schema', () => {
    it('then user_id is an ObjectId path', () => {
      const type = CreditScoreAuditSchema.path('user_id') as
        PathType | undefined;
      expect(type?.instance).toBe('ObjectId');
    });

    it('then user_id keeps exactly its declared options', () => {
      const type = CreditScoreAuditSchema.path('user_id') as PathType;
      const { type: _type, ...declared } = type.options ?? {};
      expect(declared).toEqual({ required: true, ref: 'User', index: true });
    });
  });

  describe('given a hex string id in a filter', () => {
    it('then Mongoose casts it to an ObjectId, in the shape getAudit uses', () => {
      const model = auditModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model.find({ user_id: hex }).cast(model) as Record<
        string,
        unknown
      >;

      expect(cast.user_id).toBeInstanceOf(Types.ObjectId);
      expect(String(cast.user_id)).toBe(hex);
    });

    it('then it casts in the shape getScoreHistory uses, and leaves the createdAt bound alone', () => {
      const model = auditModel();
      const hex = new Types.ObjectId().toHexString();
      const rangeStart = new Date('2026-10-01T00:00:00.000Z');

      const cast = model
        .findOne({ user_id: hex, createdAt: { $lt: rangeStart } })
        .cast(model) as Record<string, unknown>;

      expect(cast.user_id).toBeInstanceOf(Types.ObjectId);
      expect(String(cast.user_id)).toBe(hex);
      expect(cast.createdAt).toEqual({ $lt: rangeStart });
    });

    it('then a value that is not an id is a CastError, not a filter that matches nothing', () => {
      const model = auditModel();

      for (const value of ['', 'not-an-id']) {
        expect(() => model.find({ user_id: value }).cast(model)).toThrow(
          mongoose.Error.CastError,
        );
      }
    });
  });

  describe('given a write', () => {
    it('then a hex string id is stored as an ObjectId, and the row validates', async () => {
      const model = auditModel();
      const hex = new Types.ObjectId().toHexString();

      const row = new model(validAudit(hex));

      expect(row.get('user_id')).toBeInstanceOf(Types.ObjectId);
      expect(String(row.get('user_id'))).toBe(hex);
      await expect(row.validate()).resolves.toBeUndefined();
    });

    it('then a value that is not an id fails validation instead of being stored', async () => {
      const model = auditModel();

      for (const value of ['', 'not-an-id']) {
        const row = new model(validAudit(value));
        const failure = await row.validate().then(
          () => null,
          (error: unknown) => error,
        );

        expect(failure).toBeInstanceOf(mongoose.Error.ValidationError);
        expect(
          (failure as mongoose.Error.ValidationError).errors.user_id,
        ).toBeInstanceOf(mongoose.Error.CastError);
      }
    });
  });
});
