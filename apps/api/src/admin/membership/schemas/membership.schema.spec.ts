import mongoose, { Types } from 'mongoose';
import { MembershipSchema } from './membership.schema';

/**
 * Membership ids must be real ObjectId schema paths. `@Prop({ type:
 * Types.ObjectId })` compiles, but @nestjs/mongoose 12 turns the bson class
 * into an empty nested definition, so the path silently becomes `Mixed`:
 * nothing casts, and a filter holding the id as a string (every GoGoPass
 * benefit filter compares `tier_id` with the configured tier id string)
 * matches no stored ObjectId. The withdraw waiver, the Quest boost and the
 * rating boost then never apply, and the admin tier-in-use guard never finds
 * a row.
 */
describe('MembershipSchema id paths', () => {
  const model = mongoose.model(
    'MembershipSchemaSpec',
    MembershipSchema,
    'membership_schema_spec',
  );

  it.each(['user_id', 'tier_id', 'provider_entitlement_periods.tier_id'])(
    'given %s > then it is an ObjectId path, not Mixed',
    (path) => {
      expect(MembershipSchema.path(path)?.instance).toBe('ObjectId');
    },
  );

  it('given the configured tier id as a string in a filter > then the query casts it to the stored ObjectId', () => {
    const tierId = new Types.ObjectId();
    const cast = model
      .find({
        tier_id: tierId.toHexString(),
        'provider_entitlement_periods.tier_id': tierId.toHexString(),
        user_id: { $in: [tierId.toHexString()] },
      })
      .cast(model) as Record<string, unknown>;

    expect(cast.tier_id).toBeInstanceOf(Types.ObjectId);
    expect(cast['provider_entitlement_periods.tier_id']).toBeInstanceOf(
      Types.ObjectId,
    );
    expect((cast.user_id as { $in: unknown[] }).$in[0]).toBeInstanceOf(
      Types.ObjectId,
    );
  });
});
