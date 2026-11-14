import mongoose, { Types } from 'mongoose';

import { CouponSchema } from './coupon.schema';

/**
 * #2867: `offer_id` is an ObjectId path. Declared with the bson
 * `Types.ObjectId` class it was Mixed under @nestjs/mongoose 12, so Mongoose
 * cast no string id: a filter or a write kept it a string, and a string never
 * matches a stored ObjectId.
 */
type PathType = {
  instance?: string;
  options?: Record<string, unknown>;
};

function couponModel(): mongoose.Model<Record<string, unknown>> {
  return (mongoose.models.CouponSchemaSpec ??
    mongoose.model(
      'CouponSchemaSpec',
      CouponSchema,
      'coupons',
    )) as unknown as mongoose.Model<Record<string, unknown>>;
}

function validCoupon(offerId: unknown): Record<string, unknown> {
  return {
    name: 'Spec coupon',
    offer_id: offerId,
    start_date: '2026-11-01',
    end_date: '2026-11-30',
  };
}

describe('#2867 CouponSchema id paths', () => {
  describe('given the schema', () => {
    it('then offer_id is an ObjectId path', () => {
      const type = CouponSchema.path('offer_id') as PathType | undefined;
      expect(type?.instance).toBe('ObjectId');
    });

    it('then offer_id keeps exactly its declared options', () => {
      const type = CouponSchema.path('offer_id') as PathType;
      const { type: _type, ...declared } = type.options ?? {};
      expect(declared).toEqual({ ref: 'Offer' });
    });
  });

  describe('given a hex string id in a filter', () => {
    it('then Mongoose casts it to an ObjectId, in the shape getCouponId uses', () => {
      const model = couponModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model
        .find({ archived_at: { $exists: false }, offer_id: hex })
        .cast(model) as Record<string, unknown>;

      expect(cast.offer_id).toBeInstanceOf(Types.ObjectId);
      expect(String(cast.offer_id)).toBe(hex);
      expect(cast.archived_at).toEqual({ $exists: false });
    });

    it('then both spellings in the home feed $in become the same ObjectId', () => {
      const model = couponModel();
      const id = new Types.ObjectId();
      const hex = id.toHexString();

      const cast = model.find({ offer_id: { $in: [id, hex] } }).cast(model) as {
        offer_id: { $in: unknown[] };
      };

      expect(cast.offer_id.$in).toHaveLength(2);
      for (const member of cast.offer_id.$in) {
        expect(member).toBeInstanceOf(Types.ObjectId);
        expect(String(member)).toBe(hex);
      }
    });

    it('then a value that is not an id is a CastError, not a filter that matches nothing', () => {
      const model = couponModel();

      for (const value of ['', 'not-an-id']) {
        expect(() => model.find({ offer_id: value }).cast(model)).toThrow(
          mongoose.Error.CastError,
        );
      }
    });
  });

  describe('given a write', () => {
    it('then a hex string id is stored as an ObjectId, and the row validates', async () => {
      const model = couponModel();
      const hex = new Types.ObjectId().toHexString();

      const row = new model(validCoupon(hex));

      expect(row.get('offer_id')).toBeInstanceOf(Types.ObjectId);
      expect(String(row.get('offer_id'))).toBe(hex);
      await expect(row.validate()).resolves.toBeUndefined();
    });

    it('then a value that is not an id fails validation instead of being stored', async () => {
      const model = couponModel();

      for (const value of ['', 'not-an-id']) {
        const row = new model(validCoupon(value));
        const failure = await row.validate().then(
          () => null,
          (error: unknown) => error,
        );

        expect(failure).toBeInstanceOf(mongoose.Error.ValidationError);
        expect(
          (failure as mongoose.Error.ValidationError).errors.offer_id,
        ).toBeInstanceOf(mongoose.Error.CastError);
      }
    });
  });
});
