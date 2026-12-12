import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { InviterRow } from 'src/user/referral-chain';
import { User } from 'src/user/schemas/user.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import { Membership } from '../membership/schemas/membership.schema';
import {
  MEMBER_MERGE_MEMBERSHIP_PROJECTION,
  memberMergeIdForms,
  type MemberMergeMembershipRow,
  type MemberMergeUserRow,
} from './member-merge-facts';
import { PostgresMemberMergeWriteAdapter } from './member-merge-write.postgres.adapter';
import {
  MemberMergeBusyError,
  MemberMergeWritePort,
  type MemberMergeClaim,
  type MemberMergeFinish,
  type MemberMergeRecordRow,
  type MemberMergeScopeRow,
} from './member-merge-write.port';
import type { MemberMergeWithdrawalStatusRow } from './member-merge.port';
import { MemberMerge } from './schemas/member-merge.schema';

/**
 * The `users` fields the write reads from the rows it locks. The only copy
 * since #6405 Part 6b moved the write onto this port.
 */
const LOCKED_USER_PROJECTION = {
  _id: 1,
  username: 1,
  market: 1,
  wallet_frozen: 1,
  disabled: 1,
  anonymized_at: 1,
  deletion_requested_at: 1,
  deletion_scheduled_for: 1,
  merged_into_user_id: 1,
  mycashback_linked_ids: 1,
} as const;
/** Main's `MEMBERSHIP_ROWS_MAX`: a bound, not a page. */
const MEMBERSHIP_ROWS_MAX = 10;

/** MongoDB's WriteConflict: another open transaction wrote the document. */
function isWriteConflict(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 112;
}

/**
 * #6405 Part 5, PR B: `MemberMergeWritePort` on MongoDB. Each method sends
 * the call `member-merge-write.ts` sends on main, with the same filter,
 * update and options in the same key order, in the same chain order,
 * `.lean()` where main read lean, and the session of the run's token
 * (`mongoSessionOf`) exactly where main passed its session. The member ids
 * the port takes become ObjectIds where main held ObjectIds. The write runs
 * on it since Part 6b.
 *
 * Main's two `catch` blocks move here: a WriteConflict on the claim or a
 * lock becomes `MemberMergeBusyError` (main's 503s), which is not a
 * `MongoError`, so the driver aborts and does not retry, as it did for
 * main's exception. Main's 11000 check on the claim becomes `duplicateIn`:
 * `TransactionPort.run` rejects with `DuplicateKeyError`, and the write's
 * replay reads it outside the run.
 */
@Injectable()
export class MongoMemberMergeWriteAdapter extends MemberMergeWritePort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(MemberMerge.name)
    private readonly memberMergeModel: Model<MemberMerge>,
    @InjectModel(Withdraw.name) private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
  ) {
    super();
  }

  /** Main: `ensureIndexReady`; the write keeps its once-per-process memo. */
  async ensureRecordIndexes(): Promise<void> {
    await this.memberMergeModel.createIndexes();
  }

  /** Main: `lookUp`. */
  async findRecord(mergeId: string): Promise<MemberMergeRecordRow | null> {
    return (await this.memberMergeModel
      .findOne({ merge_id: mergeId })
      .lean()
      .exec()) as unknown as MemberMergeRecordRow | null;
  }

  /** Main: `releaseReplay`. */
  async replayScopeRows(
    keptId: string,
    closedId: string,
  ): Promise<MemberMergeScopeRow[]> {
    return (await this.userModel
      .find({
        _id: {
          $in: [new Types.ObjectId(keptId), new Types.ObjectId(closedId)],
        },
      })
      .select({ _id: 1, market: 1 })
      .lean()
      .exec()) as unknown as MemberMergeScopeRow[];
  }

  /** Main: `claim`. An array, so Mongoose uses the session. */
  async claimRecord(
    tx: TransactionToken,
    claim: MemberMergeClaim,
  ): Promise<string> {
    const session = mongoSessionOf(tx);
    try {
      const [record] = await this.memberMergeModel.create(
        [
          {
            merge_id: claim.mergeId,
            status: 'running',
            kept_user_id: new Types.ObjectId(claim.keptId),
            closed_user_id: new Types.ObjectId(claim.closedId),
            merged_by_id: claim.mergedById,
            merged_by_label: claim.mergedByLabel,
            reason: claim.reason,
            pictures: claim.pictures,
            started_at: claim.startedAt,
            moved: claim.moved,
          },
        ],
        { session },
      );
      return (record as unknown as { _id: Types.ObjectId })._id.toHexString();
    } catch (error) {
      // Another open transaction holds this id: it is still running.
      if (isWriteConflict(error))
        throw new MemberMergeBusyError('merge_record');
      if (isMongoDuplicateKey(error)) throw duplicateIn(tx, error);
      throw error;
    }
  }

  /** Main: `lockBoth`, one member. */
  async lockMember(
    tx: TransactionToken,
    memberId: string,
  ): Promise<MemberMergeUserRow | null> {
    const session = mongoSessionOf(tx);
    try {
      return (await this.userModel
        .findOneAndUpdate(
          { _id: new Types.ObjectId(memberId) },
          { $inc: { withdraw_lock_seq: 1, quest_task_award_lock_seq: 1 } },
          {
            session,
            returnDocument: 'after',
            projection: LOCKED_USER_PROJECTION,
          },
        )
        .lean()
        .exec()) as unknown as MemberMergeUserRow | null;
    } catch (error) {
      if (isWriteConflict(error)) throw new MemberMergeBusyError('member');
      throw error;
    }
  }

  /** Main: `recheckBlocks`, the withdrawals. */
  async withdrawalStatusesIn(
    tx: TransactionToken,
    memberId: string,
  ): Promise<MemberMergeWithdrawalStatusRow[]> {
    return (await this.withdrawModel
      .find({ user_id: memberMergeIdForms(new Types.ObjectId(memberId)) })
      .select({ _id: 0, status: 1 })
      .session(mongoSessionOf(tx))
      .lean()
      .exec()) as unknown as MemberMergeWithdrawalStatusRow[];
  }

  /** Main: `recheckBlocks`, the memberships. */
  async membershipsIn(
    tx: TransactionToken,
    memberId: string,
  ): Promise<MemberMergeMembershipRow[]> {
    return (await this.membershipModel
      .find({ user_id: memberMergeIdForms(new Types.ObjectId(memberId)) })
      .select(MEMBER_MERGE_MEMBERSHIP_PROJECTION)
      .limit(MEMBERSHIP_ROWS_MAX)
      .session(mongoSessionOf(tx))
      .lean()
      .exec()) as unknown as MemberMergeMembershipRow[];
  }

  /** Main: `mergedIntoFacts`. */
  async keptNameRowIn(
    tx: TransactionToken,
    keptId: string,
  ): Promise<MemberMergeUserRow | null> {
    const [row] = (await this.userModel
      .find({ _id: { $in: [new Types.ObjectId(keptId)] } })
      .select({ _id: 1, username: 1, anonymized_at: 1, market: 1 })
      .session(mongoSessionOf(tx))
      .lean()
      .exec()) as unknown as MemberMergeUserRow[];
    return row ?? null;
  }

  /** Main: `mergedReferredByReader` in the record movers, the hop's row read. */
  async inviterRowIn(
    tx: TransactionToken,
    memberId: string,
  ): Promise<InviterRow | null> {
    const [row] = (await this.userModel
      .find({ _id: new Types.ObjectId(memberId) })
      .select({ _id: 1, referred_by: 1, merged_into_user_id: 1 })
      .limit(1)
      .session(mongoSessionOf(tx))
      .lean()
      .exec()) as unknown as InviterRow[];
    return row ?? null;
  }

  /** Main: `pointClosedAtKept`, the pointer. */
  async pointClosedAtKept(
    tx: TransactionToken,
    keptId: string,
    closedId: string,
    now: Date,
  ): Promise<'pointed' | 'stale'> {
    const pointed = await this.userModel
      .updateOne(
        { _id: new Types.ObjectId(closedId), merged_into_user_id: null },
        {
          $set: {
            merged_into_user_id: new Types.ObjectId(keptId),
            sessions_revoked_at: now,
          },
          $inc: { session_version: 1 },
        },
        { session: mongoSessionOf(tx) },
      )
      .exec();
    return pointed.matchedCount === 1 ? 'pointed' : 'stale';
  }

  /** Main: `pointClosedAtKept`, the kept account's list. */
  async listClosedOnKept(
    tx: TransactionToken,
    keptId: string,
    closedId: string,
  ): Promise<'listed' | 'missing'> {
    const listed = await this.userModel
      .updateOne(
        { _id: new Types.ObjectId(keptId) },
        { $addToSet: { merged_account_ids: new Types.ObjectId(closedId) } },
        { session: mongoSessionOf(tx) },
      )
      .exec();
    return listed.matchedCount === 1 ? 'listed' : 'missing';
  }

  /** Main: `mergeInTransaction`, the record's last step. */
  async finishRecord(
    tx: TransactionToken,
    recordId: string,
    finish: MemberMergeFinish,
  ): Promise<'done' | 'stale'> {
    const finished = await this.memberMergeModel
      .updateOne(
        { _id: new Types.ObjectId(recordId), status: 'running' },
        {
          $set: {
            status: 'done',
            merged_at: finish.mergedAt,
            moved: finish.moved,
            result: finish.result,
            audit: finish.audit,
            moved_ids: finish.movedIds,
            removed_ids: finish.removedIds,
            moved_ids_truncated: finish.movedIdsTruncated,
            late_sweep_due: true,
          },
        },
        { session: mongoSessionOf(tx) },
      )
      .exec();
    return finished.matchedCount === 1 ? 'done' : 'stale';
  }
}

export const MEMBER_MERGE_WRITE_PORT_PROVIDER: Provider = {
  provide: MemberMergeWritePort,
  useFactory: (
    pool: Pool | null | undefined,
    userModel: Model<User> | undefined,
    memberMergeModel: Model<MemberMerge> | undefined,
    withdrawModel: Model<Withdraw> | undefined,
    membershipModel: Model<Membership> | undefined,
  ): MemberMergeWritePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresMemberMergeWriteAdapter(pool);
    }
    if (!userModel || !memberMergeModel || !withdrawModel || !membershipModel) {
      throw new Error(
        'User, MemberMerge, Withdraw, and Membership Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoMemberMergeWriteAdapter(
      userModel,
      memberMergeModel,
      withdrawModel,
      membershipModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(MemberMerge.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(Membership.name), optional: true },
  ],
};
