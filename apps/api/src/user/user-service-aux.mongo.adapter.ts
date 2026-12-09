import { Injectable, Optional, type Provider } from '@nestjs/common';
import { InjectModel, getModelToken } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  postgresTransactionClient,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  isMongoDuplicateKey,
  POSTGRES_CLIENT_MISSING_MESSAGE,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { clearEmailUndeliverable as clearUndeliverableMark } from 'src/email/email-undeliverable';
import { MongoReferralAdapter } from './referral.mongo.adapter';
import { MongoUserAccountAdapter } from './user-account.mongo.adapter';
import { NotificationDelivery } from 'src/notification/schemas/notification-delivery.schema';
import { NotificationPreference } from 'src/notification/schemas/notification-preference.schema';
import { PushDevice } from 'src/notification/schemas/push-device.schema';
import { PushOutbox } from 'src/notification/schemas/push-outbox.schema';
import { DataExportClaim } from 'src/pdpa/schemas/data-export-claim.schema';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { resolveInviterRewardSettings } from 'src/point/referral-reward-settings';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';
import {
  QuestOutbox,
  type QuestOutboxDocument,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { type MergeLinkRow, rawMergeLinkLoader } from './merged-account';
import { referredByReader } from './referral-chain';
import { REFERRAL_CLAIM_METHODS } from './referral-claim';
import {
  type CreditReferralClaimInput,
  creditReferralClaimNow,
} from './referral-claim-settle';
import { recordReferralCodeEntry } from './referral-code-entry';
import { resolveReferralCodeToUserId } from './referral-code.util';
import { recordReferralLinkOpen } from './referral-link-open';
import {
  type ReferralMemberStep,
  recordReferralMemberStep,
} from './referral-member-step';
import { recordReferralShare } from './referral-share';
import {
  forgetReferralView,
  summariseReferralView,
} from './referral-view-forget';
import { recordReferralVisitStep } from './referral-visit';
import { convertReferralVisitToMember } from './referral-visit-conversion';
import { type ReferrerCard, resolveReferrerCard } from './referrer-card';
import { ReferralClaim } from './schemas/referral-claim.schema';
import {
  ReferralCodeEntry,
  type ReferralCodeEntryDocument,
} from './schemas/referral-code-entry.schema';
import { ReferralFunnelDay } from './schemas/referral-funnel-day.schema';
import { ReferralLinkOpen } from './schemas/referral-link-open.schema';
import { ReferralShare } from './schemas/referral-share.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User, type UserDocument } from './schemas/user.schema';
import {
  type CreditReferralClaimResult,
  type UserQueryOptions,
  UserServiceAuxPort,
  type UserUpdateOptions,
} from './user-service-aux.port';

function applyQueryChain(
  query: unknown,
  options?: UserQueryOptions,
): Promise<unknown> {
  let cursor = query as {
    select?: (fields: string | Record<string, unknown>) => unknown;
    skip?: (n: number) => unknown;
    limit?: (n: number) => unknown;
    lean?: () => unknown;
    exec?: () => Promise<unknown>;
  };
  if (options?.select && cursor && typeof cursor.select === 'function') {
    cursor = cursor.select(options.select) as typeof cursor;
  }
  if (
    options?.skip !== undefined &&
    cursor &&
    typeof cursor.skip === 'function'
  ) {
    cursor = cursor.skip(options.skip) as typeof cursor;
  }
  if (
    options?.limit !== undefined &&
    cursor &&
    typeof cursor.limit === 'function'
  ) {
    cursor = cursor.limit(options.limit) as typeof cursor;
  }
  if (options?.lean && cursor && typeof cursor.lean === 'function') {
    cursor = cursor.lean() as typeof cursor;
  }
  if (cursor && typeof cursor.exec === 'function') {
    return cursor.exec();
  }
  return Promise.resolve(cursor);
}

/**
 * `UserServiceAuxPort` on MongoDB (Wave 4D-4c).
 *
 * Wraps `userModel` and all 16 auxiliary models previously injected directly
 * into `UserService`, translating MongoDB duplicate-key errors into
 * `DuplicateKeyError`.
 */
@Injectable()
export class MongoUserServiceAuxAdapter extends UserServiceAuxPort {
  constructor(
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User>,
    @Optional()
    @InjectModel(UserMyCashback.name)
    private readonly userMyCashbacksModel?: Model<UserMyCashback>,
    @Optional()
    @InjectModel(QuestTaskActivity.name)
    private readonly questTaskActivityModel?: Model<QuestTaskActivity>,
    @Optional()
    @InjectModel(WithdrawMethod.name)
    private readonly withdrawMethodModel?: Model<WithdrawMethod>,
    @Optional()
    @InjectModel(QuestOutbox.name)
    private readonly questOutboxModel?: Model<QuestOutboxDocument> | null,
    @Optional()
    @InjectModel(ReferralLinkOpen.name)
    private readonly referralLinkOpenModel?: Model<ReferralLinkOpen>,
    @Optional()
    @InjectModel(ReferralVisit.name)
    private readonly referralVisitModel?: Model<ReferralVisit>,
    @Optional()
    @InjectModel(ReferralFunnelDay.name)
    private readonly referralFunnelDayModel?: Model<ReferralFunnelDay>,
    @Optional()
    @InjectModel(ReferralCodeEntry.name)
    private readonly referralCodeEntryModel?: Model<ReferralCodeEntryDocument>,
    @Optional()
    @InjectModel(ReferralShare.name)
    private readonly referralShareModel?: Model<ReferralShare>,
    @Optional()
    @InjectModel(ReferralClaim.name)
    private readonly referralClaimModel?: Model<ReferralClaim>,
    @Optional()
    @InjectModel(ReferralProgramme.name)
    private readonly referralProgrammeModel?: Model<ReferralProgramme>,
    @Optional()
    @InjectModel(NotificationDelivery.name)
    private readonly notificationDeliveryModel?: Model<NotificationDelivery>,
    @Optional()
    @InjectModel(PushDevice.name)
    private readonly pushDeviceModel?: Model<PushDevice>,
    @Optional()
    @InjectModel(NotificationPreference.name)
    private readonly notificationPreferenceModel?: Model<NotificationPreference>,
    @Optional()
    @InjectModel(PushOutbox.name)
    private readonly pushOutboxModel?: Model<PushOutbox>,
    @Optional()
    @InjectModel(DataExportClaim.name)
    private readonly dataExportClaimModel?: Model<DataExportClaim>,
  ) {
    super();
  }

  async findUserById(
    id: unknown,
    options?: UserQueryOptions,
  ): Promise<UserDocument | null> {
    if (!this.userModel) return null;
    const query =
      options?.projection !== undefined
        ? this.userModel.findById(id, options.projection as never)
        : this.userModel.findById(id);
    const result = await applyQueryChain(query, options);
    return (result as UserDocument | null) ?? null;
  }

  async findOneUser(
    filter: Record<string, unknown>,
    options?: UserQueryOptions,
  ): Promise<UserDocument | null> {
    if (!this.userModel) return null;
    const query =
      options?.projection !== undefined
        ? this.userModel.findOne(filter, options.projection as never)
        : this.userModel.findOne(filter);
    const result = await applyQueryChain(query, options);
    return (result as UserDocument | null) ?? null;
  }

  async userExists(
    filter: Record<string, unknown>,
    hint?: string,
  ): Promise<boolean> {
    if (!this.userModel) return false;
    const query = this.userModel.exists(filter);
    const found =
      hint && typeof (query as { hint?: unknown }).hint === 'function'
        ? await (query as { hint: (h: string) => Promise<unknown> }).hint(hint)
        : await query;
    return Boolean(found);
  }

  async findUsers(
    filter: Record<string, unknown>,
    options?: UserQueryOptions,
  ): Promise<UserDocument[]> {
    if (!this.userModel) return [];
    const query =
      options?.projection !== undefined
        ? this.userModel.find(filter, options.projection as never)
        : this.userModel.find(filter);
    const result = await applyQueryChain(query, options);
    return Array.isArray(result) ? (result as UserDocument[]) : [];
  }

  async countUsers(
    filter: Record<string, unknown>,
    options?: { limit?: number },
  ): Promise<number> {
    if (!this.userModel) return 0;
    const query =
      options?.limit !== undefined
        ? this.userModel.countDocuments(filter, { limit: options.limit })
        : this.userModel.countDocuments(filter);
    if (query && typeof (query as { exec?: unknown }).exec === 'function') {
      return (await (query as { exec: () => Promise<number> }).exec()) ?? 0;
    }
    return ((await query) as unknown as number) ?? 0;
  }

  async findByIdAndUpdateUser(
    id: unknown,
    update: Record<string, unknown>,
    options?: UserUpdateOptions,
  ): Promise<UserDocument | null> {
    if (!this.userModel) return null;
    const { lean, ...mongooseOptions } = options ?? {};
    try {
      const query = this.userModel.findByIdAndUpdate(
        id,
        update as never,
        mongooseOptions as never,
      );
      const updated = lean
        ? await applyQueryChain(query, { lean })
        : await query;
      return (updated as UserDocument | null) ?? null;
    } catch (error) {
      if (isMongoDuplicateKey(error)) {
        throw new DuplicateKeyError(undefined, { cause: error });
      }
      throw error;
    }
  }

  async findOneAndUpdateUser(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: UserUpdateOptions,
  ): Promise<UserDocument | null> {
    if (!this.userModel) return null;
    const { lean, ...mongooseOptions } = options ?? {};
    try {
      const query = this.userModel.findOneAndUpdate(
        filter,
        update as never,
        mongooseOptions as never,
      );
      const updated = lean
        ? await applyQueryChain(query, { lean })
        : await query;
      return (updated as UserDocument | null) ?? null;
    } catch (error) {
      if (isMongoDuplicateKey(error)) {
        throw new DuplicateKeyError(undefined, { cause: error });
      }
      throw error;
    }
  }

  async updateOneUser(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<{ modifiedCount?: number }> {
    if (!this.userModel) return { modifiedCount: 0 };
    const result =
      options !== undefined
        ? await this.userModel.updateOne(
            filter,
            update as never,
            options as never,
          )
        : await this.userModel.updateOne(filter, update as never);
    return result as { modifiedCount?: number };
  }

  async updateManyUsers(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<unknown> {
    if (!this.userModel) return { modifiedCount: 0 };
    return this.userModel.updateMany(filter, update as never);
  }

  async resolveReferrerCard(
    value?: string | null,
  ): Promise<ReferrerCard | null> {
    if (!this.userModel) return null;
    return resolveReferrerCard(this.userModel, value);
  }

  async readReferredBy(userId: string): Promise<unknown> {
    if (!this.userModel) return null;
    return referredByReader(this.userModel)(userId);
  }

  referredByReader(): (userId: string) => Promise<unknown> {
    if (!this.userModel) return async () => null;
    return referredByReader(this.userModel);
  }

  async rawMergeLinkLoader(
    userId: Types.ObjectId | string,
  ): Promise<MergeLinkRow | null> {
    if (!this.userModel) return null;
    const objectId =
      userId instanceof Types.ObjectId
        ? userId
        : Types.ObjectId.isValid(userId)
          ? new Types.ObjectId(userId)
          : null;
    if (!objectId) return null;
    return rawMergeLinkLoader(this.userModel)(objectId);
  }

  async clearUndeliverableMark(
    address: string,
    now: Date = new Date(),
  ): Promise<number> {
    if (!this.userModel) return 0;
    return clearUndeliverableMark(
      new MongoUserAccountAdapter(this.userModel),
      address,
      now,
    );
  }

  async resolveReferralCodeToUserId(
    rawCode?: string | null,
  ): Promise<Types.ObjectId | null> {
    if (!this.userModel) return null;
    return resolveReferralCodeToUserId(this.userModel, rawCode);
  }

  async findMyCashbacksByIds(
    ids: unknown[],
  ): Promise<Array<Record<string, unknown>>> {
    if (!this.userMyCashbacksModel || ids.length === 0) return [];
    const query = this.userMyCashbacksModel.find({ _id: { $in: ids } });
    const rows =
      typeof (query as { lean?: unknown }).lean === 'function'
        ? await (query as { lean: () => Promise<unknown> }).lean()
        : await query;
    return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
  }

  hasQuestOutbox(): boolean {
    return Boolean(this.questOutboxModel);
  }

  async upsertQuestOutbox(
    filter: Record<string, unknown>,
    doc: object,
  ): Promise<void> {
    if (!this.questOutboxModel) return;
    await this.questOutboxModel.updateOne(
      filter,
      { $setOnInsert: doc },
      { upsert: true },
    );
  }

  hasReferralShare(): boolean {
    return Boolean(this.referralShareModel);
  }

  async recordReferralShare(input: {
    channel: string;
    referralCode: string;
    referrerUserId: string;
  }): Promise<void> {
    if (!this.referralShareModel) return;
    await recordReferralShare(this.referralShareModel, input as never);
  }

  hasReferralLinkOpen(): boolean {
    return Boolean(this.referralLinkOpenModel);
  }

  async recordReferralLinkOpen(input: {
    linkShape?: string | null;
    resolved: boolean;
    value?: string | null;
  }): Promise<void> {
    if (!this.referralLinkOpenModel) return;
    await recordReferralLinkOpen(this.referralLinkOpenModel, input as never);
  }

  hasReferralVisits(): boolean {
    return Boolean(this.referralVisitModel);
  }

  hasReferralVisitFunnel(): boolean {
    return Boolean(this.referralVisitModel && this.referralFunnelDayModel);
  }

  private referralAdapter() {
    return new MongoReferralAdapter(
      this.referralVisitModel as Model<ReferralVisit>,
      this.referralProgrammeModel,
      undefined,
      this.referralFunnelDayModel,
      this.referralLinkOpenModel,
      this.referralCodeEntryModel as never,
    );
  }

  async recordReferralVisitStep(input: {
    consentGranted: boolean;
    device: string | null;
    linkShape?: string | null;
    referralCode: string;
    step: string;
    viewId: string | null;
  }): Promise<void> {
    if (!this.referralVisitModel || !this.referralFunnelDayModel) return;
    await recordReferralVisitStep(
      {
        referrals: this.referralAdapter(),
      },
      input as never,
    );
  }

  async convertReferralVisitToMember(input: {
    consentGranted: boolean;
    consentId?: string | null;
    device: string | null;
    userId?: string | null;
  }): Promise<void> {
    if (
      !this.referralVisitModel ||
      !this.referralFunnelDayModel ||
      !this.userModel
    ) {
      return;
    }
    await convertReferralVisitToMember(
      {
        funnelModel: this.referralFunnelDayModel,
        userModel: this.userModel,
        visitModel: this.referralVisitModel,
      },
      input as never,
    );
  }

  async recordReferralMemberStep(input: {
    now?: Date;
    step: ReferralMemberStep;
    userId: Types.ObjectId;
  }): Promise<void> {
    if (!this.referralVisitModel || !this.referralFunnelDayModel) return;
    await recordReferralMemberStep(
      {
        funnelModel: this.referralFunnelDayModel,
        visitModel: this.referralVisitModel,
      },
      input,
    );
  }

  async findVisitsByConvertedUserId(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    if (!this.referralVisitModel) return [];
    const rows = await this.referralVisitModel
      .find({ converted_user_id: friendId })
      .select('referral_code converted_at first_seen_at')
      .lean()
      .exec();
    return Array.isArray(rows)
      ? (rows as unknown as Array<Record<string, unknown>>)
      : [];
  }

  async previewReferralVisitRetention(input: {
    consentId?: string | null;
  }): Promise<{ deletesOn: Date | null; held: number }> {
    if (!this.referralVisitModel) return { deletesOn: null, held: 0 };
    return summariseReferralView(
      { visitModel: this.referralVisitModel },
      input,
    );
  }

  async purgeExpiredReferralVisits(input: {
    consentId?: string | null;
  }): Promise<{ deleted: number }> {
    if (!this.referralVisitModel) return { deleted: 0 };
    return forgetReferralView({ visitModel: this.referralVisitModel }, input);
  }

  hasReferralCodeEntry(): boolean {
    return Boolean(this.referralCodeEntryModel);
  }

  async recordReferralCodeEntry(input: {
    resolvedInviterId: string | null;
    source: string;
    typed: string;
    userId: Types.ObjectId;
  }): Promise<void> {
    if (!this.referralCodeEntryModel) return;
    await recordReferralCodeEntry(
      { referrals: this.referralAdapter() },
      input as never,
    );
  }

  hasReferralClaim(): boolean {
    return Boolean(this.referralClaimModel);
  }

  async findReferralClaimsForFriend(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    if (!this.referralClaimModel) return [];
    const rows = await this.referralClaimModel
      .find({
        claimant_id: friendId,
        status: { $in: ['pending', 'approved', 'rejected'] },
      })
      .select('inviter_id status')
      .lean()
      .exec();
    return Array.isArray(rows)
      ? (rows as unknown as Array<Record<string, unknown>>)
      : [];
  }

  async createReferralClaim(doc: Record<string, unknown>): Promise<void> {
    if (!this.referralClaimModel) return;
    try {
      await this.referralClaimModel.create(doc);
    } catch (error) {
      if (isMongoDuplicateKey(error)) {
        throw new DuplicateKeyError(undefined, { cause: error });
      }
      throw error;
    }
  }

  async findReferralClaimsByInviter(
    inviterId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    if (!this.referralClaimModel) return [];
    const rows = await this.referralClaimModel
      .find({
        inviter_id: inviterId,
        named_by: { $in: [...REFERRAL_CLAIM_METHODS] },
      })
      .sort({ createdAt: -1 })
      .limit(50)
      .select('createdAt masked status')
      .lean()
      .exec()
      .catch(() => []);
    return Array.isArray(rows)
      ? (rows as unknown as Array<Record<string, unknown>>)
      : [];
  }

  async findPendingReferralClaimsForClaimant(
    claimantId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    if (!this.referralClaimModel) return [];
    const rows = await this.referralClaimModel
      .find({ claimant_id: claimantId, status: 'pending' })
      .select('inviter_id')
      .lean()
      .exec();
    return Array.isArray(rows)
      ? (rows as unknown as Array<Record<string, unknown>>)
      : [];
  }

  async findApprovedReferralClaimsForUser(
    claimantId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    if (!this.referralClaimModel) return [];
    const rows = await this.referralClaimModel
      .find({ claimant_id: claimantId, status: 'approved' })
      .select('decided_by evidence inviter_id status')
      .lean()
      .exec();
    return Array.isArray(rows)
      ? (rows as unknown as Array<Record<string, unknown>>)
      : [];
  }

  async creditReferralClaimNow(
    input: CreditReferralClaimInput,
    warn?: (message: string) => void,
  ): Promise<CreditReferralClaimResult> {
    if (!this.referralClaimModel || !this.userModel) {
      return { credited: false, reason: 'already_referred' };
    }
    return creditReferralClaimNow(
      {
        claimModel: this.referralClaimModel,
        questOutboxModel: this.questOutboxModel ?? undefined,
        userModel: this.userModel,
        warn,
      },
      input,
    );
  }

  hasReferralProgramme(): boolean {
    return Boolean(this.referralProgrammeModel);
  }

  async readReferralBonusPaused(): Promise<boolean> {
    if (!this.referralProgrammeModel) return true;
    const programme = await this.referralProgrammeModel
      .findOne()
      .select('referral_bonus_paused')
      .lean()
      .exec();
    return resolveInviterRewardSettings(
      programme as { referral_bonus_paused?: boolean } | null,
    ).referral_bonus_paused;
  }

  async deleteQuestTaskActivitiesForUser(actorKey: string): Promise<number> {
    if (!this.questTaskActivityModel) return 0;
    const res = await this.questTaskActivityModel.deleteMany({
      actor_key: actorKey,
    });
    return res?.deletedCount ?? 0;
  }

  async deleteWithdrawMethodsForUser(userId: Types.ObjectId): Promise<number> {
    if (!this.withdrawMethodModel) return 0;
    const res = await this.withdrawMethodModel.deleteMany({ user_id: userId });
    return res?.deletedCount ?? 0;
  }

  async deleteDataExportClaimsForUser(userId: Types.ObjectId): Promise<number> {
    if (!this.dataExportClaimModel) return 0;
    const res = await this.dataExportClaimModel.deleteMany({
      _id: userId,
    });
    return res?.deletedCount ?? 0;
  }

  async deleteReferralVisitsForUser(userId: Types.ObjectId): Promise<number> {
    if (!this.referralVisitModel) return 0;
    const res = await this.referralVisitModel.deleteMany({
      converted_user_id: userId,
    });
    return res?.deletedCount ?? 0;
  }

  async deleteNotificationDeliveriesForUser(
    userId: Types.ObjectId,
  ): Promise<number> {
    if (!this.notificationDeliveryModel) return 0;
    const res = await this.notificationDeliveryModel.deleteMany({
      user_id: userId,
    });
    return res?.deletedCount ?? 0;
  }

  async deletePushDevicesForUser(userId: Types.ObjectId): Promise<number> {
    if (!this.pushDeviceModel) return 0;
    const res = await this.pushDeviceModel.deleteMany({ user_id: userId });
    return res?.deletedCount ?? 0;
  }

  async deleteNotificationPreferencesForUser(
    userId: Types.ObjectId,
  ): Promise<number> {
    if (!this.notificationPreferenceModel) return 0;
    const res = await this.notificationPreferenceModel.deleteMany({
      user_id: userId,
    });
    return res?.deletedCount ?? 0;
  }

  async deletePushOutboxForUser(userId: Types.ObjectId): Promise<number> {
    if (!this.pushOutboxModel) return 0;
    const res = await this.pushOutboxModel.deleteMany({ user_id: userId });
    return res?.deletedCount ?? 0;
  }
}

function usesPostgres(): boolean {
  return resolveDataStoreConfig(process.env).store === 'postgres';
}

async function sharedClient(
  pool: Pool | null | undefined,
): Promise<PostgresTransactionClient> {
  if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
  try {
    return await postgresTransactionClient.open(pool);
  } catch {
    throw new Error(POSTGRES_CLIENT_MISSING_MESSAGE);
  }
}

export const USER_SERVICE_AUX_PORT_PROVIDER: Provider = {
  provide: UserServiceAuxPort,
  useFactory: async (
    pool?: Pool | null,
    userModel?: Model<User>,
    userMyCashbacksModel?: Model<UserMyCashback>,
    questTaskActivityModel?: Model<QuestTaskActivity>,
    withdrawMethodModel?: Model<WithdrawMethod>,
    questOutboxModel?: Model<QuestOutboxDocument> | null,
    referralLinkOpenModel?: Model<ReferralLinkOpen>,
    referralVisitModel?: Model<ReferralVisit>,
    referralFunnelDayModel?: Model<ReferralFunnelDay>,
    referralCodeEntryModel?: Model<ReferralCodeEntryDocument>,
    referralShareModel?: Model<ReferralShare>,
    referralClaimModel?: Model<ReferralClaim>,
    referralProgrammeModel?: Model<ReferralProgramme>,
    notificationDeliveryModel?: Model<NotificationDelivery>,
    pushDeviceModel?: Model<PushDevice>,
    notificationPreferenceModel?: Model<NotificationPreference>,
    pushOutboxModel?: Model<PushOutbox>,
    dataExportClaimModel?: Model<DataExportClaim>,
  ): Promise<UserServiceAuxPort> => {
    if (!usesPostgres()) {
      return new MongoUserServiceAuxAdapter(
        userModel,
        userMyCashbacksModel,
        questTaskActivityModel,
        withdrawMethodModel,
        questOutboxModel,
        referralLinkOpenModel,
        referralVisitModel,
        referralFunnelDayModel,
        referralCodeEntryModel,
        referralShareModel,
        referralClaimModel,
        referralProgrammeModel,
        notificationDeliveryModel,
        pushDeviceModel,
        notificationPreferenceModel,
        pushOutboxModel,
        dataExportClaimModel,
      );
    }
    const client = await sharedClient(pool);
    const { PostgresUserServiceAuxAdapter } =
      require('./user-service-aux.postgres.adapter') as typeof import('./user-service-aux.postgres.adapter');
    return new PostgresUserServiceAuxAdapter(client);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(UserMyCashback.name), optional: true },
    { token: getModelToken(QuestTaskActivity.name), optional: true },
    { token: getModelToken(WithdrawMethod.name), optional: true },
    { token: getModelToken(QuestOutbox.name), optional: true },
    { token: getModelToken(ReferralLinkOpen.name), optional: true },
    { token: getModelToken(ReferralVisit.name), optional: true },
    { token: getModelToken(ReferralFunnelDay.name), optional: true },
    { token: getModelToken(ReferralCodeEntry.name), optional: true },
    { token: getModelToken(ReferralShare.name), optional: true },
    { token: getModelToken(ReferralClaim.name), optional: true },
    { token: getModelToken(ReferralProgramme.name), optional: true },
    { token: getModelToken(NotificationDelivery.name), optional: true },
    { token: getModelToken(PushDevice.name), optional: true },
    { token: getModelToken(NotificationPreference.name), optional: true },
    { token: getModelToken(PushOutbox.name), optional: true },
    { token: getModelToken(DataExportClaim.name), optional: true },
  ],
};
