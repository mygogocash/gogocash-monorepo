import mongoose, { Types } from 'mongoose';

import { MembershipSchema } from './membership.schema';

/**
 * #2867: a membership's three id paths are ObjectId paths. Declared with the
 * bson `Types.ObjectId` class they were Mixed under @nestjs/mongoose 12, so
 * Mongoose cast no string id: a filter or a write kept it a string, and a
 * string never matches a stored ObjectId.
 */
const ID_PATHS = [
  'user_id',
  'tier_id',
  'provider_entitlement_periods.tier_id',
] as const;

type PathType = {
  instance?: string;
  options?: { ref?: unknown; required?: unknown };
};

function membershipModel(): mongoose.Model<Record<string, unknown>> {
  return (mongoose.models.MembershipSchemaSpec ??
    mongoose.model(
      'MembershipSchemaSpec',
      MembershipSchema,
      'memberships',
    )) as unknown as mongoose.Model<Record<string, unknown>>;
}

describe('#2867 MembershipSchema id paths', () => {
  describe('given the schema', () => {
    it.each(ID_PATHS)('then %s is an ObjectId path', (idPath) => {
      const type = MembershipSchema.path(idPath) as PathType | undefined;
      expect(type?.instance).toBe('ObjectId');
    });

    it('then each keeps its ref and stays required', () => {
      expect(
        ID_PATHS.map((idPath) => {
          const type = MembershipSchema.path(idPath) as PathType;
          return [idPath, type.options?.ref, type.options?.required];
        }),
      ).toEqual([
        ['user_id', 'User', true],
        ['tier_id', 'MembershipTier', true],
        ['provider_entitlement_periods.tier_id', 'MembershipTier', true],
      ]);
    });
  });

  describe('given a hex string id in a filter', () => {
    it('then Mongoose casts it to an ObjectId on each path', () => {
      const model = membershipModel();
      const hex = new Types.ObjectId().toHexString();

      const cast = model
        .find({
          user_id: hex,
          tier_id: hex,
          'provider_entitlement_periods.tier_id': hex,
        })
        .cast(model) as Record<string, unknown>;

      for (const idPath of ID_PATHS) {
        expect(cast[idPath]).toBeInstanceOf(Types.ObjectId);
        expect(String(cast[idPath])).toBe(hex);
      }
    });

    it('then a value that is not an id is a CastError, not a filter that matches nothing', () => {
      const model = membershipModel();

      for (const value of ['', 'gogopass']) {
        expect(() => model.find({ tier_id: value }).cast(model)).toThrow(
          mongoose.Error.CastError,
        );
      }
    });
  });

  describe('given a hex string id in a write', () => {
    it('then Mongoose stores an ObjectId on each path, and the row validates', async () => {
      const model = membershipModel();
      const hex = new Types.ObjectId().toHexString();
      const start = new Date('2026-11-01T00:00:00.000Z');
      const end = new Date('2026-12-01T00:00:00.000Z');

      const row = new model({
        user_id: hex,
        tier_id: hex,
        start_date: start,
        end_date: end,
        provider_entitlement_periods: [
          {
            start_date: start,
            end_date: end,
            tier_id: hex,
            entitlement_id: 'gogopass',
            product_id: 'gogopass_monthly_thb_v2',
            environment: 'production',
          },
        ],
      });

      const periods = row.get('provider_entitlement_periods') as Array<{
        tier_id?: unknown;
      }>;
      for (const value of [
        row.get('user_id'),
        row.get('tier_id'),
        periods[0]?.tier_id,
      ]) {
        expect(value).toBeInstanceOf(Types.ObjectId);
        expect(String(value)).toBe(hex);
      }
      await expect(row.validate()).resolves.toBeUndefined();
    });
  });
});
