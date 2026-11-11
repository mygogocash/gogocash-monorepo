import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import mongoose, { Connection, Model, Types } from 'mongoose';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  assertInScope,
  HQ_ACCESS,
  marketCodesOf,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { AnalyticsService } from 'src/analytics/analytics.service';
import { requireObjectId } from 'src/common/mongo-query';
import {
  ACCOUNT_DELETION_GRACE_DAYS,
  accountDeletionRequestFilter,
  accountDeletionRequestUpdate,
} from 'src/user/account-deletion-schedule';
import {
  MERGED_LIST_PROJECTION,
  closedAccountsOf,
  readMergedPointer,
  storedObjectId,
  type MergedListRow,
} from 'src/user/merged-account';
import { User } from 'src/user/schemas/user.schema';

/** What the admin "Delete personal data" action did (#4066). */
export type AdminErasureResult = {
  status: 'scheduled' | 'already_scheduled' | 'already_deleted';
  /** When the nightly purge anonymizes the account (ISO), or null. */
  deletionScheduledFor: string | null;
  /** When the account was anonymized (ISO), or null while it has not been. */
  anonymizedAt: string | null;
  /**
   * #4336 (founder answer 3 B, review round 1 money L6): the closed accounts
   * merged into this one, straight or along a chain, that are erased with
   * it: their personal data goes after this account's, their money records
   * stay. A deletion this call started schedules them on the same dates.
   * Empty when there are none, and for an account already deleted.
   */
  mergedAccountIds: string[];
};

type ErasureStateRow = {
  _id: Types.ObjectId;
  market?: unknown;
  deletion_requested_at?: Date | null;
  deletion_scheduled_for?: Date | null;
  anonymized_at?: Date | null;
  merged_into_user_id?: unknown;
  merged_account_ids?: unknown;
  deletion_follows_user_id?: unknown;
};

function isoOrNull(value: Date | null | undefined): string | null {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : null;
}

/**
 * #4066 (D20, decided 25 Oct 2026): the admin "Delete personal data" action.
 * It starts the member flow's own account deletion with the same rules
 * (account-deletion-schedule.ts): only an account with no deletion request
 * moves, and the purge date is 30 days out. The nightly purge
 * (`UserService.purgeDueAccountDeletions`) then anonymizes the account and
 * keeps its money records, exactly as for a member's own request. As in the
 * member flow, the member can still cancel during those 30 days. The request
 * and its activity event are written in one transaction, so a deletion is
 * never started without its record.
 */
@Injectable()
export class AdminMemberErasureService {
  private readonly logger = new Logger(AdminMemberErasureService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectConnection() private readonly connection: Connection,
    private readonly adminActivity: AdminActivityService,
    private readonly analytics: AnalyticsService,
  ) {}

  async scheduleErasure(
    rawUserId: string,
    actor: AdminActor,
    access: AdminGeoAccess = HQ_ACCESS,
    now: Date = new Date(),
  ): Promise<AdminErasureResult> {
    const userId = requireObjectId(rawUserId, 'user id');
    const before = await this.readState(userId);
    if (!before) throw new NotFoundException('User not found');
    assertInScope(marketCodesOf(before), access.countrySet);
    // #4336, founder answer 3 B (1 Nov 2026), replacing "both ways" from the
    // #5165 L8 note: deleting a CLOSED (merged) account deletes only it and
    // never schedules the account it was merged into, nor the accounts
    // merged into it (review round 2 L-c). Deleting the KEPT account also
    // schedules every live account merged into it, and the answer names them
    // (review round 1 money L6). The nightly purge erases them after the kept
    // account (`UserService.purgeDueAccountDeletions`).
    if (before.anonymized_at) return this.existingResult(before, []);
    const mergedAccountIds = await this.mergedInto(before);
    if (before.deletion_requested_at) {
      // Review round 3 MR3-3: a closed account whose deletion only follows
      // its kept account's (`deletion_follows_user_id`) becomes its own
      // deletion here, so a cancel on the kept account can no longer take
      // back the deletion an admin asked for (answer 3 B).
      const follows = storedObjectId(before.deletion_follows_user_id);
      if (follows) {
        return this.adoptFollowedDeletion(userId, before, follows, actor);
      }
      return this.existingResult(before, mergedAccountIds);
    }

    const update = accountDeletionRequestUpdate(now);
    const outcome = { scheduled: false };
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        outcome.scheduled = false;
        const updated = await this.userModel.findOneAndUpdate(
          accountDeletionRequestFilter(userId),
          update,
          { returnDocument: 'after', session },
        );
        if (!updated) return;
        // The accounts merged into this one go on the same dates, marked as
        // following it, so the purge erases them after it and takes the
        // stamp back if this deletion is cancelled (review round 2 L-a). One
        // with its own deletion already started keeps it (answer 3 B).
        if (mergedAccountIds.length > 0) {
          await this.userModel.updateMany(
            {
              _id: mongoose.trusted({
                $in: mergedAccountIds.map((id) => new Types.ObjectId(id)),
              }),
              deletion_requested_at: null,
              anonymized_at: null,
            },
            { $set: { ...update, deletion_follows_user_id: userId } },
            { session },
          );
        }
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'user.erasure_scheduled',
            entity_type: 'user',
            entity_id: userId.toHexString(),
            summary: `Scheduled personal data deletion in ${ACCOUNT_DELETION_GRACE_DAYS} days`,
            metadata: {
              deletion_scheduled_for:
                update.deletion_scheduled_for.toISOString(),
              grace_days: ACCOUNT_DELETION_GRACE_DAYS,
              // #4336 (founder answer 3 B): the closed accounts scheduled
              // with this one. Listed under their activity too.
              ...(mergedAccountIds.length > 0
                ? {
                    merged_account_ids: mergedAccountIds,
                    subject_ids: mergedAccountIds,
                  }
                : {}),
            },
          },
          session,
        );
        outcome.scheduled = true;
      });
    } finally {
      await session.endSession();
    }

    if (outcome.scheduled) {
      // #4422: after the commit, and only when this call started it.
      this.captureDeletionRequested(userId.toHexString());
      return {
        status: 'scheduled',
        deletionScheduledFor: update.deletion_scheduled_for.toISOString(),
        anonymizedAt: null,
        mergedAccountIds,
      };
    }
    // A member's own request won the race; nothing was written here.
    const after = await this.readState(userId);
    if (!after) throw new NotFoundException('User not found');
    if (!after.anonymized_at && !after.deletion_requested_at) {
      throw new ConflictException(
        "This member's deletion changed while you were saving. Refresh and try again.",
      );
    }
    return this.existingResult(
      after,
      after.anonymized_at ? [] : mergedAccountIds,
    );
  }

  /**
   * #4422: the `data_deletion_requested` event the member's own request sends
   * (`UserService.requestAccountDeletion`), so the weekly PDPA deletion chart
   * counts admin-started deletions too. Same shape as the member path: the
   * member id and the scope, no contact or profile data. `userId` is what
   * makes it the distinct id; without it the event is dropped. Fire-and-forget:
   * analytics never fails the request.
   */
  private captureDeletionRequested(userId: string): void {
    this.analytics
      .capture(
        'data_deletion_requested',
        { userId, distinctId: userId, platform: 'api' },
        { request_id: userId, scope: 'account' },
      )
      .catch((error: unknown) =>
        this.logger.error(
          `Analytics emit failed for data_deletion_requested: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        ),
      );
  }

  private readState(userId: Types.ObjectId): Promise<ErasureStateRow | null> {
    return this.userModel
      .findById(userId)
      .select(
        '_id market deletion_requested_at deletion_scheduled_for anonymized_at merged_into_user_id merged_account_ids deletion_follows_user_id',
      )
      .lean<ErasureStateRow>()
      .exec();
  }

  /**
   * Review round 3 MR3-3: an admin "Delete personal data" on a closed account
   * whose deletion was stamped only because its kept account is being
   * deleted. The stamp's dates stay; the follow mark goes, in one
   * transaction with the activity entry, so the deletion is this account's
   * own from now on. If the mark is gone by then (the purge took the stamp
   * back), the current state is answered.
   */
  private async adoptFollowedDeletion(
    userId: Types.ObjectId,
    before: ErasureStateRow,
    follows: Types.ObjectId,
    actor: AdminActor,
  ): Promise<AdminErasureResult> {
    const adopted = { done: false };
    const session = await this.connection.startSession();
    try {
      await session.withTransaction(async () => {
        adopted.done = false;
        const updated = await this.userModel.findOneAndUpdate(
          {
            _id: userId,
            anonymized_at: null,
            deletion_follows_user_id: follows,
          },
          { $unset: { deletion_follows_user_id: '' } },
          { returnDocument: 'after', session },
        );
        if (!updated) return;
        await this.adminActivity.appendRequired(
          {
            actor_type: 'admin',
            actor_id: actor.id,
            actor_label: actor.label,
            action: 'user.erasure_scheduled',
            entity_type: 'user',
            entity_id: userId.toHexString(),
            summary:
              'Made the scheduled personal data deletion this account’s own',
            metadata: {
              deletion_scheduled_for: isoOrNull(before.deletion_scheduled_for),
              no_longer_follows_user_id: follows.toHexString(),
            },
          },
          session,
        );
        adopted.done = true;
      });
    } finally {
      await session.endSession();
    }
    if (adopted.done) {
      this.captureDeletionRequested(userId.toHexString());
      return {
        status: 'scheduled',
        deletionScheduledFor: isoOrNull(before.deletion_scheduled_for),
        anonymizedAt: null,
        mergedAccountIds: [],
      };
    }
    const after = await this.readState(userId);
    if (!after) throw new NotFoundException('User not found');
    return this.existingResult(after, []);
  }

  /**
   * #4336: the live (not yet erased) accounts merged into `account`, straight
   * or along a chain, oldest link first. None for an account that is itself
   * closed, or whose pointer is malformed: answer 3 B deletes only it. Found
   * by `_id` from the kept account's `merged_account_ids` (the merge
   * transaction writes it), never by a scan (review round 2 MR2-1); until a
   * merge runs, none.
   */
  private async mergedInto(account: ErasureStateRow): Promise<string[]> {
    if (readMergedPointer(account.merged_into_user_id).state !== 'none') {
      return [];
    }
    const rows = await closedAccountsOf(
      account,
      async (ids) =>
        (await this.userModel
          .find(
            { _id: mongoose.trusted({ $in: ids }) },
            MERGED_LIST_PROJECTION,
            { lean: true },
          )
          .exec()) as unknown as MergedListRow[],
      (listedId, listedBy) =>
        this.logger.error(
          `Account ${listedId} is listed as merged into ${listedBy} but does not point there; not scheduled with it (#4336)`,
        ),
    );
    return rows.map((row) => String(row._id));
  }

  private existingResult(
    row: ErasureStateRow,
    mergedAccountIds: string[],
  ): AdminErasureResult {
    if (row.anonymized_at) {
      return {
        status: 'already_deleted',
        deletionScheduledFor: isoOrNull(row.deletion_scheduled_for),
        anonymizedAt: isoOrNull(row.anonymized_at),
        mergedAccountIds: [],
      };
    }
    return {
      status: 'already_scheduled',
      deletionScheduledFor: isoOrNull(row.deletion_scheduled_for),
      anonymizedAt: null,
      mergedAccountIds,
    };
  }
}
