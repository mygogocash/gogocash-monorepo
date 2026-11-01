import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';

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
  MergedAccountUnresolvedError,
  followMergedAccount,
} from 'src/user/merged-account';
import { User } from 'src/user/schemas/user.schema';

/** What the admin "Delete personal data" action did (#4066). */
export type AdminErasureResult = {
  status: 'scheduled' | 'already_scheduled' | 'already_deleted';
  /** When the nightly purge anonymizes the account (ISO), or null. */
  deletionScheduledFor: string | null;
  /** When the account was anonymized (ISO), or null while it has not been. */
  anonymizedAt: string | null;
};

type ErasureStateRow = {
  _id: Types.ObjectId;
  market?: unknown;
  deletion_requested_at?: Date | null;
  deletion_scheduled_for?: Date | null;
  anonymized_at?: Date | null;
  merged_into_user_id?: unknown;
};

/**
 * #4336 slice C: the answer when the requested account was merged into
 * another one and the merge link cannot be followed. Nothing is scheduled.
 */
export const MERGED_ERASURE_LINK_BROKEN_MESSAGE =
  "This account was merged into another account, but the link between them can't be read, so its personal data can't be scheduled for deletion yet. Ask engineering to check the merge.";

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
    const requestedId = requireObjectId(rawUserId, 'user id');
    const requested = await this.readState(requestedId);
    if (!requested) throw new NotFoundException('User not found');
    assertInScope(marketCodesOf(requested), access.countrySet);
    // #4336 slice C (#5165 L8): a closed (merged) account and the account it
    // was merged into are one person, so the deletion is started on the kept
    // account, at the end of the merge chain. That is the account the member
    // signs in to, sees the 30 days on, and can cancel from; the nightly
    // purge then erases every account merged into it with it
    // (`UserService.purgeDueAccountDeletions`).
    const before = await this.erasureTarget(requested);
    const userId = new Types.ObjectId(String(before._id));
    const forwarded = !userId.equals(requestedId);
    if (forwarded) assertInScope(marketCodesOf(before), access.countrySet);
    if (before.anonymized_at || before.deletion_requested_at) {
      return this.existingResult(before);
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
              // #4336 slice C: asked on a closed account, started on the
              // kept one. Listed under both accounts' activity.
              ...(forwarded
                ? {
                    requested_user_id: requestedId.toHexString(),
                    subject_ids: [requestedId.toHexString()],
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
    return this.existingResult(after);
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
        '_id market deletion_requested_at deletion_scheduled_for anonymized_at merged_into_user_id',
      )
      .lean<ErasureStateRow>()
      .exec();
  }

  /**
   * #4336 slice C: the account a deletion is started on: the requested one,
   * or the end of its merge chain. A chain that cannot be followed refuses
   * the request (#5165 L4): starting it on the closed account alone would
   * leave the same person's kept account untouched with nothing to show it.
   */
  private async erasureTarget(
    requested: ErasureStateRow,
  ): Promise<ErasureStateRow> {
    try {
      return (
        await followMergedAccount<ErasureStateRow>(requested, (id) =>
          this.readState(id),
        )
      ).account;
    } catch (error) {
      if (!(error instanceof MergedAccountUnresolvedError)) throw error;
      this.logger.error(`Erasure refused: ${error.message} (#4336)`);
      throw new ConflictException(MERGED_ERASURE_LINK_BROKEN_MESSAGE);
    }
  }

  private existingResult(row: ErasureStateRow): AdminErasureResult {
    if (row.anonymized_at) {
      return {
        status: 'already_deleted',
        deletionScheduledFor: isoOrNull(row.deletion_scheduled_for),
        anonymizedAt: isoOrNull(row.anonymized_at),
      };
    }
    return {
      status: 'already_scheduled',
      deletionScheduledFor: isoOrNull(row.deletion_scheduled_for),
      anonymizedAt: null,
    };
  }
}
