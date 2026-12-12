import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { ReferralPayout } from 'src/point/schemas/referral-payout.schema';
import {
  everAwardedProgressFilter,
  referralScopeKey,
} from 'src/quest-task-engine/quest-task-progress.service';
import { buildReferralAttributionRepairedOutboxDoc } from 'src/quest-task-engine/referral-phone-verified-recovery';
import { QuestOutbox } from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { QuestTaskProgress } from 'src/quest-task-engine/schemas/quest-task-progress.schema';
import { NO_INVITER_YET } from 'src/user/referral-claim-settle';
import { resolveReferralCodeToUserId } from 'src/user/referral-code.util';
import { User } from 'src/user/schemas/user.schema';

import { AdminActivityService } from '../activity/admin-activity.service';
import {
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import type {
  AttributionRepairStore,
  RepairRecord,
} from './referral-attribution-repair';
import { ReferralAttributionRepairPort } from './referral-attribution-repair.port';
import { PostgresReferralAttributionRepairAdapter } from './referral-attribution-repair.postgres.adapter';
import { ReferralAttributionRepair } from './schemas/referral-attribution-repair.schema';

/** A concurrent writer took the same chain `seq`; the retry chains after it. */
const CHAIN_RETRY_LIMIT = 3;

/** A stored inviter that can be looked up by id; anything else stays unnamed. */
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

function toRecord(row: Record<string, unknown> | null): RepairRecord | null {
  if (!row) return null;
  return {
    id: String(row._id),
    seq: Number(row.seq),
    action: row.action as RepairRecord['action'],
    friend_id: String(row.friend_id),
    from_inviter: (row.from_inviter as string | null) ?? null,
    to_inviter: (row.to_inviter as string | null) ?? null,
    actor_id: String(row.actor_id),
    actor_label: String(row.actor_label),
    reason: String(row.reason),
    occurred_at: new Date(row.occurred_at as string | Date),
    reverts: (row.reverts as string | null) ?? null,
    prev_hash: (row.prev_hash as string | null) ?? null,
    hash: String(row.hash),
  };
}

/**
 * MongoDB adapter for {@link ReferralAttributionRepairPort} (#2608).
 */
@Injectable()
export class MongoReferralAttributionRepairAdapter extends ReferralAttributionRepairPort {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(ReferralPayout.name)
    private readonly payoutModel: Model<ReferralPayout>,
    @InjectModel(ReferralAttributionRepair.name)
    private readonly repairModel: Model<ReferralAttributionRepair>,
    private readonly adminActivity: AdminActivityService,
    @InjectModel(QuestOutbox.name)
    private readonly questOutboxModel: Model<QuestOutbox>,
    @InjectModel(QuestTaskProgress.name)
    private readonly questProgressModel: Model<QuestTaskProgress>,
  ) {
    super();
  }

  async findFriendById(
    friendId: Types.ObjectId,
  ): Promise<Record<string, unknown> | null> {
    return (await this.userModel
      .findById(friendId)
      .lean()
      .exec()) as unknown as Record<string, unknown> | null;
  }

  async resolveReferralCodeOwner(code: string): Promise<Types.ObjectId | null> {
    return resolveReferralCodeToUserId(this.userModel, code);
  }

  async readInviterUsernames(
    ids: readonly string[],
    countrySet: AdminGeoAccess['countrySet'],
  ): Promise<Map<string, string>> {
    if (!ids.length) return new Map();
    const people = (await this.userModel
      .find(
        mergeMarketScope(
          { _id: { $in: ids.map((value) => new Types.ObjectId(value)) } },
          countrySet,
        ),
      )
      .select('username')
      .lean()
      .exec()) as unknown as { _id?: unknown; username?: unknown }[];
    return new Map(
      people.map((person) => [
        String(person._id),
        typeof person.username === 'string' ? person.username : '',
      ]),
    );
  }

  store(): AttributionRepairStore {
    const s = (session: unknown) => (session as ClientSession) ?? null;
    return {
      readUser: async (id, session) => {
        if (!Types.ObjectId.isValid(id)) return null;
        const row = (await this.userModel
          .findById(new Types.ObjectId(id))
          .select('referred_by username merged_into_user_id')
          .session(s(session))
          .lean()
          .exec()) as unknown as Record<string, unknown> | null;
        return row
          ? {
              _id: String(row._id),
              referred_by: (row.referred_by as string | null) ?? null,
              username: (row.username as string) ?? '',
              // As stored (lean), so a malformed pointer still reads as
              // merged and the repair's walk can follow an id (#9096).
              ...(row.merged_into_user_id === undefined
                ? {}
                : { merged_into_user_id: row.merged_into_user_id }),
            }
          : null;
      },
      creditedForFriend: async (friendId, referrerId, session) => {
        const match: Record<string, unknown> = {
          referee_id: new Types.ObjectId(friendId),
        };
        if (referrerId && Types.ObjectId.isValid(referrerId)) {
          match.referrer_id = new Types.ObjectId(referrerId);
        }
        const [row] = (await this.payoutModel
          .aggregate([
            { $match: match },
            {
              $group: {
                _id: null,
                count: { $sum: 1 },
                total: { $sum: '$bonus_amount' },
              },
            },
          ])
          .session(s(session))
          .exec()) as { count?: number; total?: number }[];
        return {
          count: Number(row?.count ?? 0),
          total: Number(row?.total ?? 0),
        };
      },
      setInviterIfUnset: async (friendId, inviterId, session) => {
        const res = await this.userModel.updateOne(
          { _id: new Types.ObjectId(friendId), $or: NO_INVITER_YET },
          { $set: { referred_by: inviterId } },
          { session: s(session) },
        );
        return Number(res?.modifiedCount ?? 0) === 1;
      },
      restoreInviterIfStill: async (friendId, expected, previous, session) => {
        const res = await this.userModel.updateOne(
          { _id: new Types.ObjectId(friendId), referred_by: expected },
          previous
            ? { $set: { referred_by: previous } }
            : { $unset: { referred_by: '' } },
          { session: s(session) },
        );
        return Number(res?.modifiedCount ?? 0) === 1;
      },
      lastRepair: async (session) =>
        toRecord(
          (await this.repairModel
            .findOne({})
            .sort({ seq: -1 })
            .session(s(session))
            .lean()
            .exec()) as unknown as Record<string, unknown> | null,
        ),
      findRepair: async (id, session) =>
        Types.ObjectId.isValid(id)
          ? toRecord(
              (await this.repairModel
                .findById(new Types.ObjectId(id))
                .session(s(session))
                .lean()
                .exec()) as unknown as Record<string, unknown> | null,
            )
          : null,
      findUndoOf: async (repairId, session) =>
        toRecord(
          (await this.repairModel
            .findOne({ reverts: repairId })
            .session(s(session))
            .lean()
            .exec()) as unknown as Record<string, unknown> | null,
        ),
      listForFriend: async (friendId, session) =>
        (
          (await this.repairModel
            .find({ friend_id: friendId })
            .sort({ seq: 1 })
            .session(s(session))
            .lean()
            .exec()) as unknown as Record<string, unknown>[]
        ).map((row) => toRecord(row)!),
      insertRepair: async (doc, session) => {
        const [created] = await this.repairModel.create([doc], {
          session: s(session),
        });
        return toRecord(
          created.toObject() as unknown as Record<string, unknown>,
        )!;
      },
      appendActivity: (input, session) =>
        this.adminActivity.appendRequired(
          input as Parameters<AdminActivityService['appendRequired']>[0],
          s(session) ?? undefined,
        ),
      queueJoinPoints: async (friendId, inviterId, occurredAt, session) => {
        const doc = buildReferralAttributionRepairedOutboxDoc({
          userId: new Types.ObjectId(friendId),
          referrerId: new Types.ObjectId(inviterId),
          occurredAt,
        });
        const res = await this.questOutboxModel.updateOne(
          {
            source_type: doc.source_type,
            source_event_id: doc.source_event_id,
          },
          { $setOnInsert: doc },
          { upsert: true, session: s(session) },
        );
        return Number(res?.upsertedCount ?? 0) === 1
          ? 'queued'
          : 'already_queued';
      },
      questPointsEarned: async (friendId, inviterId, session) => {
        if (!OBJECT_ID_HEX.test(friendId) || !OBJECT_ID_HEX.test(inviterId)) {
          return false;
        }
        const friend = new Types.ObjectId(friendId);
        const inviter = new Types.ObjectId(inviterId);
        const row = await this.questProgressModel
          .findOne({
            progress_scope_key: {
              $in: [
                referralScopeKey(inviter, friend, 'joined'),
                referralScopeKey(inviter, friend, 'purchased'),
              ],
            },
            ...everAwardedProgressFilter(),
          })
          .select('_id')
          .session(s(session))
          .lean()
          .exec();
        return Boolean(row);
      },
      joinPointsUnsettled: async (friendId, session) => {
        const row = await this.questOutboxModel
          .findOne({
            source_type: 'account_registration',
            aggregate_id: friendId.toLowerCase(),
            status: { $in: ['pending', 'leased', 'retryable'] },
          })
          .select('_id')
          .session(s(session))
          .lean()
          .exec();
        return Boolean(row);
      },
      transaction: async (fn) => {
        for (let attempt = 1; ; attempt += 1) {
          const session = await this.userModel.db.startSession();
          try {
            let result: Awaited<ReturnType<typeof fn>> | undefined;
            await session.withTransaction(async () => {
              result = await fn(session);
            });
            return result as Awaited<ReturnType<typeof fn>>;
          } catch (error) {
            const duplicate = (error as { code?: number })?.code === 11000;
            if (!duplicate || attempt >= CHAIN_RETRY_LIMIT) throw error;
          } finally {
            await session.endSession();
          }
        }
      },
    };
  }
}

export const REFERRAL_ATTRIBUTION_REPAIR_PORT_PROVIDER: Provider = {
  provide: ReferralAttributionRepairPort,
  useFactory: (
    pool: Pool | null | undefined,
    userModel: Model<User> | undefined,
    payoutModel: Model<ReferralPayout> | undefined,
    repairModel: Model<ReferralAttributionRepair> | undefined,
    adminActivity: AdminActivityService | undefined,
    questOutboxModel: Model<QuestOutbox> | undefined,
    questProgressModel: Model<QuestTaskProgress> | undefined,
  ): ReferralAttributionRepairPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresReferralAttributionRepairAdapter(pool);
    }
    if (
      !userModel ||
      !payoutModel ||
      !repairModel ||
      !adminActivity ||
      !questOutboxModel ||
      !questProgressModel
    ) {
      throw new Error(
        'ReferralAttributionRepair Mongoose models and AdminActivityService are required when DATA_STORE is mongo',
      );
    }
    return new MongoReferralAttributionRepairAdapter(
      userModel,
      payoutModel,
      repairModel,
      adminActivity,
      questOutboxModel,
      questProgressModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(ReferralPayout.name), optional: true },
    { token: getModelToken(ReferralAttributionRepair.name), optional: true },
    { token: AdminActivityService, optional: true },
    { token: getModelToken(QuestOutbox.name), optional: true },
    { token: getModelToken(QuestTaskProgress.name), optional: true },
  ],
};
