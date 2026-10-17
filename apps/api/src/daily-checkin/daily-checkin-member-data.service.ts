import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  DailyCheckin,
  type DailyCheckinDocument,
} from './schemas/daily-checkin.schema';

export type DailyCheckinMemberExport = {
  dailyCheckins: Record<string, unknown>[];
};

type Row = Record<string, unknown>;

/** Drops undefined keys so an absent optional field is absent, not `null`-ish. */
function defined(record: Row): Row {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined),
  );
}

/**
 * The member's own Daily Rewards records, for the two PDPA duties that are
 * hand-maintained lists elsewhere: the export (PdpaGatherService) and the
 * erasure (UserService.purgeDueAccountDeletions). Same pattern as
 * SavedItemsMemberDataService.
 *
 * Export is allowlisted field by field: the ledger key, the cycle id and the
 * claim fence (`next_day_key`) are internal idempotency identities and never
 * leave.
 *
 * Erasure deletes every check-in row. The points those check-ins granted are
 * ordinary `points` ledger rows and follow the account's existing rule.
 *
 * Production port: v2's service also exports and erases the member's Day-7
 * coupons. The coupon is not ported, so there is no coupon section.
 */
@Injectable()
export class DailyCheckinMemberDataService {
  constructor(
    @InjectModel(DailyCheckin.name)
    private readonly checkinModel: Model<DailyCheckinDocument>,
  ) {}

  async gatherForUser(userId: string): Promise<DailyCheckinMemberExport> {
    if (!Types.ObjectId.isValid(userId)) {
      return { dailyCheckins: [] };
    }
    const oid = new Types.ObjectId(userId);
    const checkins = await this.checkinModel
      .find({ user_id: oid })
      .sort({ day_key: 1 })
      .lean();
    return {
      dailyCheckins: (checkins as unknown as Row[]).map((row) =>
        defined({
          dayKey: row.day_key,
          cycleDay: row.cycle_day,
          streakLength: row.streak_length,
          points: row.points,
          scheduleVersion: row.schedule_version,
          createdAt: row.createdAt,
        }),
      ),
    };
  }

  /**
   * Erasure. Store errors propagate on purpose: the caller skips the
   * anonymizing write and retries the whole account on the next run, rather
   * than marking it erased while these rows survive.
   */
  async purgeForUser(userId: Types.ObjectId): Promise<{ checkins: number }> {
    const checkins = await this.checkinModel.deleteMany({ user_id: userId });
    return { checkins: checkins.deletedCount ?? 0 };
  }
}
