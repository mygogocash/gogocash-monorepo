import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { ClientSession, Model, Types } from 'mongoose';

import { requireObjectId } from 'src/common/mongo-query';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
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
  HQ_ACCESS,
  assertInScope,
  marketCodesOf,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  applyAttributionRepair,
  hashRepairRecord,
  previewAttributionRepair,
  repairQueuesJoinPoints,
  undoAttributionRepair,
  type AttributionRepairStore,
  type RepairActor,
  type RepairContext,
  type RepairRecord,
} from './referral-attribution-repair';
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
 * The Mongo side of the inviter repair tool (#2608). Every rule lives in
 * `referral-attribution-repair.ts`; this file only adapts storage and scope.
 */
@Injectable()
export class ReferralAttributionRepairService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(ReferralPayout.name)
    private readonly payoutModel: Model<ReferralPayout>,
    @InjectModel(ReferralAttributionRepair.name)
    private readonly repairModel: Model<ReferralAttributionRepair>,
    private readonly adminActivity: AdminActivityService,
    private readonly referralProgramme: ReferralProgrammeService,
    /*
     * Where a repair queues the inviter's JOIN POINTS (D17), and where its
     * undo looks for an account event still waiting. Required: a repair that
     * cannot queue its points must not run (that was the #2777 gap).
     */
    @InjectModel(QuestOutbox.name)
    private readonly questOutboxModel: Model<QuestOutbox>,
    /* Read only: whether the repaired inviter was ever paid quest points. */
    @InjectModel(QuestTaskProgress.name)
    private readonly questProgressModel: Model<QuestTaskProgress>,
  ) {}

  private store(): AttributionRepairStore {
    const s = (session: unknown) => (session as ClientSession) ?? null;
    return {
      readUser: async (id, session) => {
        if (!Types.ObjectId.isValid(id)) return null;
        const row = (await this.userModel
          .findById(new Types.ObjectId(id))
          .select('referred_by username')
          .session(s(session))
          .lean()
          .exec()) as unknown as Record<string, unknown> | null;
        return row
          ? {
              _id: String(row._id),
              referred_by: (row.referred_by as string | null) ?? null,
              username: (row.username as string) ?? '',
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
                count: mongoose.trusted({ $sum: 1 }),
                total: mongoose.trusted({ $sum: '$bonus_amount' }),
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
            progress_scope_key: mongoose.trusted({
              $in: [
                referralScopeKey(inviter, friend, 'joined'),
                referralScopeKey(inviter, friend, 'purchased'),
              ],
            }),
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
            status: mongoose.trusted({
              $in: ['pending', 'leased', 'retryable'],
            }),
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

  private async context(): Promise<RepairContext> {
    const reward = await this.referralProgramme.rewardSettings();
    return {
      store: this.store(),
      now: () => new Date(),
      maxConversions: reward.inviter_max_conversions,
      // Read per request (#2608 D17 brake).
      queueJoinPoints: repairQueuesJoinPoints(),
    };
  }

  /** The friend must be inside the operator's markets before anything else. */
  private async assertFriendInScope(friendId: string, access: AdminGeoAccess) {
    const friendObjectId = requireObjectId(friendId, 'friend id');
    const friend = await this.userModel.findById(friendObjectId).lean().exec();
    if (!friend) throw new NotFoundException(`User ${friendId} not found`);
    assertInScope(marketCodesOf(friend), access.countrySet);
    return friendObjectId.toHexString();
  }

  /** A member id as typed, or the member an invite code belongs to. */
  private async resolveInviter(value: string): Promise<string> {
    const trimmed = (value ?? '').trim();
    if (/^[a-fA-F0-9]{24}$/.test(trimmed)) return trimmed;
    const owner = await resolveReferralCodeToUserId(this.userModel, trimmed);
    return owner ? owner.toHexString() : '';
  }

  async preview(
    friendId: string,
    inviter: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const id = await this.assertFriendInScope(friendId, access);
    return previewAttributionRepair(await this.context(), {
      friendId: id,
      inviterId: await this.resolveInviter(inviter),
    });
  }

  async apply(
    friendId: string,
    body: { inviter: string; reason: string },
    actor: RepairActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const id = await this.assertFriendInScope(friendId, access);
    return applyAttributionRepair(await this.context(), {
      friendId: id,
      inviterId: await this.resolveInviter(body.inviter),
      reason: body.reason,
      actor,
    });
  }

  async undo(
    repairId: string,
    body: { reason: string },
    actor: RepairActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const ctx = await this.context();
    const original = await ctx.store.findRepair(repairId);
    if (!original) throw new NotFoundException('That repair does not exist.');
    await this.assertFriendInScope(original.friend_id, access);
    return undoAttributionRepair(ctx, {
      repairId,
      reason: body.reason,
      actor,
    });
  }

  /**
   * Every repair and undo for one friend, each with its own hash checked, and
   * since #4067 each inviter's username beside their id, so the page can print
   * "Nobody → Suda Rattana" as board 8A draws it.
   *
   * The names are read here, at request time, and never stored: the hash
   * covers the stored record only, so naming cannot disturb `hash_ok` or the
   * chain. They are read with the operator's market clause, the one the
   * friends list applies to an inviter's name, so an inviter outside their
   * markets keeps an empty name and the page shows the id it already shows.
   */
  async history(friendId: string, access: AdminGeoAccess = HQ_ACCESS) {
    const id = await this.assertFriendInScope(friendId, access);
    const records = await this.store().listForFriend(id);
    const undone = new Set(
      records.filter((r) => r.reverts).map((r) => r.reverts as string),
    );
    const nameOf = await this.inviterNames(records, access);
    const nameFor = (inviter: string | null) =>
      inviter ? (nameOf.get(inviter.toLowerCase()) ?? '') : '';
    return {
      items: records.map((record) => ({
        ...record,
        occurred_at: record.occurred_at.toISOString(),
        hash_ok: hashRepairRecord(record) === record.hash,
        undone: undone.has(record.id),
        from_inviter_name: nameFor(record.from_inviter),
        to_inviter_name: nameFor(record.to_inviter),
      })),
    };
  }

  /** One read for every inviter in a history, however many rows name them. */
  private async inviterNames(
    records: RepairRecord[],
    access: AdminGeoAccess,
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        records
          .flatMap((r) => [r.from_inviter, r.to_inviter])
          .filter(
            (value): value is string =>
              typeof value === 'string' && OBJECT_ID_HEX.test(value),
          )
          .map((value) => value.toLowerCase()),
      ),
    ];
    if (!ids.length) return new Map();
    const people = (await this.userModel
      .find(
        mergeMarketScope(
          {
            _id: mongoose.trusted({
              $in: ids.map((value) => new Types.ObjectId(value)),
            }),
          },
          access.countrySet,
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
}
