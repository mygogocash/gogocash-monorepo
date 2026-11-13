import mongoose, { Types } from 'mongoose';

import { CouponActivitySchema } from './coupon-activity.schema';

/**
 * #2867: `coupon_id` is an ObjectId path. Declared with the bson
 * `Types.ObjectId` class it was Mixed under @nestjs/mongoose 12, so Mongoose
 * cast no string id: a filter or a write kept it a string, and a string never
 * matches a stored ObjectId.
 */
type PathType = {
  instance?: string;
  options?: { ref?: unknown; required?: unknown; index?: unknown };
};

function activityModel(): mongoose.Model<Record<string, unknown>> {
  return (mongoose.models.CouponActivitySchemaSpec ??
    mongoose.model(
      'CouponActivitySchemaSpec',
      CouponActivitySchema,
      'coupon_activities',
    )) as unknown as mongoose.Model<Record<string, unknown>>;
}

function validActivity(couponId: unknown): Record<string, unknown> {
  return {
    coupon_id: couponId,
    event_type: 'view',
    dedupe_key: 'coupon-1:view:event-1',
    occurred_at: new Date('2026-11-01T00:00:00.000Z'),
  };
}

describe('#2867 CouponActivitySchema id paths', () => {
  describe('given the schema', () => {
    it('then coupon_id is an ObjectId path', () => {
      const type = CouponActivitySchema.path('coupon_id') as
        PathType | undefined;
      expect(type?.instance).toBe('ObjectId');
    });

    it('then coupon_id keeps its ref and index, and stays required', () => {
      const type = CouponActivitySchema.path('coupon_id') as PathType;
      expect({
        ref: type.options?.ref,
        required: type.options?.required,
        index: type.options?.index,
      }).toEqual({ ref: 'Coupon', required: true, index: true });
    });
  });

  describe('given a hex string id in a filter', () => {
    it('then Mongoose casts it to an ObjectId, in the shape the insights counts use', () => {
      const model = activityModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model
        .find({ coupon_id: hex, event_type: 'redemption' })
        .cast(model) as Record<string, unknown>;

      expect(cast.coupon_id).toBeInstanceOf(Types.ObjectId);
      expect(String(cast.coupon_id)).toBe(hex);
      expect(cast.event_type).toBe('redemption');
    });

    it('then a value that is not an id is a CastError, not a filter that matches nothing', () => {
      const model = activityModel();

      for (const value of ['', 'not-an-id']) {
        expect(() => model.find({ coupon_id: value }).cast(model)).toThrow(
          mongoose.Error.CastError,
        );
      }
    });
  });

  describe('given a write', () => {
    it('then a hex string id is stored as an ObjectId, and the row validates', async () => {
      const model = activityModel();
      const hex = new Types.ObjectId().toHexString();

      const row = new model(validActivity(hex));

      expect(row.get('coupon_id')).toBeInstanceOf(Types.ObjectId);
      expect(String(row.get('coupon_id'))).toBe(hex);
      await expect(row.validate()).resolves.toBeUndefined();
    });

    it('then a value that is not an id fails validation instead of being stored', async () => {
      const model = activityModel();

      const row = new model(validActivity('not-an-id'));
      const failure = await row.validate().then(
        () => null,
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(mongoose.Error.ValidationError);
      expect(
        (failure as mongoose.Error.ValidationError).errors.coupon_id,
      ).toBeInstanceOf(mongoose.Error.CastError);
    });
  });
});
