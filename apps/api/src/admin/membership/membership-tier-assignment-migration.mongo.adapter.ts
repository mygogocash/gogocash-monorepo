import mongoose, { type Model } from 'mongoose';

import {
  MEMBERSHIP_TIER_ASSIGNMENT_MISSING_FILTER,
  type MembershipTierAssignmentMigrationStore,
} from './membership-tier-assignment-migration';
import {
  Membership,
  type MembershipDocument,
  MembershipSchema,
} from './schemas/membership.schema';

export function createMongoMembershipTierAssignmentMigrationStore(): MembershipTierAssignmentMigrationStore {
  const membershipModel = (mongoose.models[Membership.name] ??
    mongoose.model(
      Membership.name,
      MembershipSchema,
    )) as Model<MembershipDocument>;
  return {
    async inventory() {
      const [total, missing, valid] = await Promise.all([
        membershipModel.countDocuments({}),
        membershipModel.countDocuments(
          MEMBERSHIP_TIER_ASSIGNMENT_MISSING_FILTER,
        ),
        membershipModel.countDocuments({
          tier_assignment_started_at: { $type: 'date' },
        }),
      ]);
      return {
        total,
        missing,
        valid,
        malformed: total - missing - valid,
      };
    },
    async backfillMissing(baseline) {
      const result = await membershipModel.updateMany(
        MEMBERSHIP_TIER_ASSIGNMENT_MISSING_FILTER,
        { $set: { tier_assignment_started_at: baseline } },
      );
      return {
        matched: result.matchedCount,
        modified: result.modifiedCount,
      };
    },
  };
}
