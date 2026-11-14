import mongoose, { Types } from 'mongoose';

import { DailyCheckinSchema } from './daily-checkin.schema';

/**
 * #2867: `user_id` is an ObjectId path. Declared with the bson
 * `Types.ObjectId` class it was Mixed under @nestjs/mongoose 12, so Mongoose
 * cast no string id: a filter or a write kept it a string, and a string never
 * matches a stored ObjectId. The claim's unique `(user_id, day_key)` fence is
 * keyed on this path, so a string spelling also slipped past the fence.
 */
type PathType = {
  instance?: string;
  options?: Record<string, unknown>;
};

function checkinModel(): mongoose.Model<Record<string, unknown>> {
  return (mongoose.models.DailyCheckinSchemaSpec ??
    mongoose.model(
      'DailyCheckinSchemaSpec',
      DailyCheckinSchema,
      'daily_checkins',
    )) as unknown as mongoose.Model<Record<string, unknown>>;
}

function validCheckin(userId: unknown): Record<string, unknown> {
  return {
    user_id: userId,
    day_key: '2026-11-14',
    cycle_id: '2026-11-14',
    cycle_day: 1,
    streak_length: 1,
    points: 10,
    schedule_version: 'spec-v1',
    point_idempotency_key: 'daily_checkin:spec:2026-11-14',
  };
}

describe('#2867 DailyCheckinSchema id paths', () => {
  describe('given the schema', () => {
    it('then user_id is an ObjectId path', () => {
      const type = DailyCheckinSchema.path('user_id') as PathType | undefined;
      expect(type?.instance).toBe('ObjectId');
    });

    it('then user_id keeps exactly its declared options', () => {
      const type = DailyCheckinSchema.path('user_id') as PathType;
      const { type: _type, ...declared } = type.options ?? {};
      expect(declared).toEqual({ required: true, ref: 'User' });
    });
  });

  describe('given a hex string id in a filter', () => {
    it('then Mongoose casts it to an ObjectId, in the shape loadState, the export and the erasure use', () => {
      const model = checkinModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model.find({ user_id: hex }).cast(model) as Record<
        string,
        unknown
      >;

      expect(cast.user_id).toBeInstanceOf(Types.ObjectId);
      expect(String(cast.user_id)).toBe(hex);
    });

    it('then it casts in the through-day read of loadState, and leaves the day_key bound alone', () => {
      const model = checkinModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model
        .find({ user_id: hex, day_key: { $lte: '2026-11-14' } })
        .cast(model) as Record<string, unknown>;

      expect(cast.user_id).toBeInstanceOf(Types.ObjectId);
      expect(String(cast.user_id)).toBe(hex);
      expect(cast.day_key).toEqual({ $lte: '2026-11-14' });
    });

    it('then a value that is not an id is a CastError, not a filter that matches nothing', () => {
      const model = checkinModel();

      for (const value of ['', 'not-an-id']) {
        expect(() => model.find({ user_id: value }).cast(model)).toThrow(
          mongoose.Error.CastError,
        );
      }
    });
  });

  describe('given a write', () => {
    it('then a hex string id is stored as an ObjectId, and the row validates', async () => {
      const model = checkinModel();
      const hex = new Types.ObjectId().toHexString();

      const row = new model(validCheckin(hex));

      expect(row.get('user_id')).toBeInstanceOf(Types.ObjectId);
      expect(String(row.get('user_id'))).toBe(hex);
      await expect(row.validate()).resolves.toBeUndefined();
    });

    it('then a value that is not an id fails validation instead of being stored', async () => {
      const model = checkinModel();

      for (const value of ['', 'not-an-id']) {
        const row = new model(validCheckin(value));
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
