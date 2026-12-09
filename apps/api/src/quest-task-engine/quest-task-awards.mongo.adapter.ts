import { Injectable, Optional, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model } from 'mongoose';
import type { Pool } from 'pg';

import { MongoAdDoubleLedgerAdapter } from 'src/ads/ad-double-ledger.mongo.adapter';
import { reverseQuestTaskAdDouble } from 'src/ads/ad-double-reversal';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import { Brand } from 'src/brand/schemas/brand.schema';
import { Membership } from 'src/admin/membership/schemas/membership.schema';
import { loadLinkedBrandNames } from 'src/offer/customer-offer-names';
import { Point } from 'src/point/schemas/point.schema';
import { Quest } from 'src/point/schemas/quest.schema';
import { rawMergeLinkLoader } from 'src/user/merged-account';
import { refuseIfMerged } from 'src/user/merged-account-lock';
import { ReferralClaim } from 'src/user/schemas/referral-claim.schema';
import { User } from 'src/user/schemas/user.schema';

import { QuestTaskAwardsPort, type AwardTx } from './quest-task-awards.port';
import { PostgresQuestTaskAwardsAdapter } from './quest-task-awards.postgres.adapter';
import { QuestContribution } from './schemas/quest-contribution.schema';
import { QuestConversionState } from './schemas/quest-conversion-state.schema';
import { QuestEventIngestion } from './schemas/quest-event-ingestion.schema';
import { QuestTaskProgress } from './schemas/quest-task-progress.schema';

function sessionOf(tx: AwardTx): ClientSession | undefined {
  return tx ? mongoSessionOf(tx) : undefined;
}

function withSession(tx: AwardTx): { session: ClientSession | undefined } {
  return { session: sessionOf(tx) };
}

function asPlain<T>(value: T): T {
  if (
    value &&
    typeof (value as { toObject?: unknown }).toObject === 'function'
  ) {
    return (value as unknown as { toObject: () => T }).toObject();
  }
  return value;
}

function asPlainList(value: unknown): unknown[] {
  return (Array.isArray(value) ? value : []).map((row) => asPlain(row));
}

/**
 * `QuestTaskAwardsPort` on MongoDB (#6403 Part 9a). Each method sends the
 * query `QuestTaskProgressService` sent before the move, including the
 * session argument. Store errors are not caught.
 */
@Injectable()
export class MongoQuestTaskAwardsAdapter extends QuestTaskAwardsPort {
  constructor(
    @InjectModel(Quest.name) private readonly questModel: Model<Quest>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Membership.name)
    private readonly membershipModel: Model<Membership>,
    @InjectModel(Point.name) private readonly pointModel: Model<Point>,
    @InjectModel(QuestEventIngestion.name)
    private readonly ingestionModel: Model<QuestEventIngestion>,
    @InjectModel(QuestTaskProgress.name)
    private readonly progressModel: Model<QuestTaskProgress>,
    @InjectModel(QuestContribution.name)
    private readonly contributionModel: Model<QuestContribution>,
    @InjectModel(QuestConversionState.name)
    private readonly conversionStateModel: Model<QuestConversionState>,
    @Optional()
    @InjectModel(ReferralClaim.name)
    private readonly referralClaimModel?: Model<ReferralClaim>,
    @Optional()
    @InjectModel(Brand.name)
    private readonly brandModel?: Model<Brand>,
  ) {
    super();
  }

  async ingestionFindOne(filter: unknown, tx: AwardTx) {
    return asPlain(
      await this.ingestionModel.findOne(filter as never, null, withSession(tx)),
    );
  }

  async ingestionCreate(doc: unknown, tx: AwardTx) {
    await this.ingestionModel.create([doc], withSession(tx));
  }

  async ingestionUpdateOne(filter: unknown, update: unknown, tx: AwardTx) {
    await this.ingestionModel.updateOne(
      filter as never,
      update as never,
      withSession(tx),
    );
  }

  async questFind(filter: unknown, tx: AwardTx) {
    return asPlainList(
      await this.questModel.find(filter as never, null, withSession(tx)),
    );
  }

  async questUpdateOne(filter: unknown, update: unknown, tx: AwardTx) {
    return this.questModel.updateOne(
      filter as never,
      update as never,
      withSession(tx),
    );
  }

  async questFindById(id: unknown, tx: AwardTx) {
    return asPlain(
      await this.questModel.findById(id as never, null, withSession(tx)),
    );
  }

  async questLeanById(id: unknown) {
    return this.questModel.findById(id as never).lean();
  }

  async customerQuests(filter: unknown) {
    return asPlainList(
      await this.questModel
        .find(filter as never)
        .sort({ start_date: 1 })
        .populate({
          path: 'tasks.offer',
          select:
            'offer_id merchant_id offer_name offer_name_display logo logo_circle logo_mobile logo_desktop disabled status brand_id',
        }),
    );
  }

  async userFindById(
    id: unknown,
    projection: unknown,
    tx: AwardTx,
    lean: boolean,
  ) {
    return asPlain(
      await this.userModel.findById(
        id as never,
        projection as never,
        lean ? { lean: true as const, ...withSession(tx) } : withSession(tx),
      ),
    );
  }

  async userFindLean(filter: unknown, projection: unknown, tx: AwardTx) {
    return this.userModel
      .find(filter as never, projection as never, withSession(tx))
      .lean();
  }

  async userUpdateOne(filter: unknown, update: unknown, tx: AwardTx) {
    return this.userModel.updateOne(
      filter as never,
      update as never,
      withSession(tx),
    );
  }

  async refuseMerged(id: unknown, tx: AwardTx) {
    await refuseIfMerged(this.userModel, id as never, sessionOf(tx) as never);
  }

  mergeLinkLoader(tx: AwardTx) {
    return rawMergeLinkLoader(this.userModel, sessionOf(tx) as never);
  }

  async progressFindOne(filter: unknown, projection: unknown, tx: AwardTx) {
    return asPlain(
      await this.progressModel.findOne(
        filter as never,
        projection as never,
        withSession(tx),
      ),
    );
  }

  async progressFind(filter: unknown) {
    return asPlainList(await this.progressModel.find(filter as never));
  }

  async progressFindLean(filter: unknown) {
    return this.progressModel.find(filter as never).lean();
  }

  async progressUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
    upsert: boolean,
  ) {
    return this.progressModel.updateOne(filter as never, update as never, {
      upsert,
      ...withSession(tx),
    });
  }

  async progressCount(filter: unknown, tx: AwardTx) {
    return this.progressModel.countDocuments(filter as never, withSession(tx));
  }

  async progressDistinct(field: string, filter: unknown, tx: AwardTx) {
    return this.progressModel.distinct(field, filter as never, withSession(tx));
  }

  async membershipFindOne(
    filter: unknown,
    tx: AwardTx,
    absent: 'empty' | 'undefined',
  ) {
    return asPlain(
      await this.membershipModel.findOne(
        filter as never,
        null,
        tx ? withSession(tx) : absent === 'undefined' ? withSession(null) : {},
      ),
    );
  }

  async conversionFindOne(filter: unknown, projection: unknown, tx: AwardTx) {
    return asPlain(
      await this.conversionStateModel.findOne(
        filter as never,
        projection as never,
        withSession(tx),
      ),
    );
  }

  async conversionUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
    upsert: boolean,
  ) {
    return this.conversionStateModel.updateOne(
      filter as never,
      update as never,
      { upsert, ...withSession(tx) },
    );
  }

  async conversionCount(filter: unknown, tx: AwardTx) {
    return this.conversionStateModel.countDocuments(
      filter as never,
      withSession(tx),
    );
  }

  async contributionFindOne(filter: unknown, projection: unknown, tx: AwardTx) {
    return asPlain(
      await this.contributionModel.findOne(
        filter as never,
        projection as never,
        withSession(tx),
      ),
    );
  }

  async contributionCreate(doc: unknown, tx: AwardTx) {
    await this.contributionModel.create([doc], withSession(tx));
  }

  async pointUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
    upsert: boolean,
  ) {
    return this.pointModel.updateOne(filter as never, update as never, {
      upsert,
      ...withSession(tx),
    });
  }

  async pointFindOne(filter: unknown, projection: unknown, tx: AwardTx) {
    return asPlain(
      await this.pointModel.findOne(
        filter as never,
        projection as never,
        withSession(tx),
      ),
    );
  }

  async reverseAdDouble(awardIdentity: string, tx: AwardTx) {
    await reverseQuestTaskAdDouble({
      ledger: new MongoAdDoubleLedgerAdapter(this.pointModel as never),
      awardIdentity,
      tx,
    });
  }

  async approvedClaims(friendId: unknown, tx: AwardTx) {
    if (!this.referralClaimModel) return null;
    return this.referralClaimModel
      .find(
        { claimant_id: friendId, status: 'approved' },
        'decided_by evidence inviter_id status',
        withSession(tx),
      )
      .lean();
  }

  async brandNames(offers: unknown[]) {
    return loadLinkedBrandNames(this.brandModel, offers);
  }
}

export const QUEST_TASK_AWARDS_PORT_PROVIDER: Provider = {
  provide: QuestTaskAwardsPort,
  useFactory: (
    pool?: Pool | null,
    quests?: Model<Quest>,
    users?: Model<User>,
    memberships?: Model<Membership>,
    points?: Model<Point>,
    ingestions?: Model<QuestEventIngestion>,
    progress?: Model<QuestTaskProgress>,
    contributions?: Model<QuestContribution>,
    conversions?: Model<QuestConversionState>,
    claims?: Model<ReferralClaim>,
    brands?: Model<Brand>,
  ): QuestTaskAwardsPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresQuestTaskAwardsAdapter(pool);
    }
    if (
      !quests ||
      !users ||
      !memberships ||
      !points ||
      !ingestions ||
      !progress ||
      !contributions ||
      !conversions
    ) {
      throw new Error('Mongoose models are missing for QuestTaskAwardsPort');
    }
    return new MongoQuestTaskAwardsAdapter(
      quests,
      users,
      memberships,
      points,
      ingestions,
      progress,
      contributions,
      conversions,
      claims,
      brands,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Quest.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(Membership.name), optional: true },
    { token: getModelToken(Point.name), optional: true },
    { token: getModelToken(QuestEventIngestion.name), optional: true },
    { token: getModelToken(QuestTaskProgress.name), optional: true },
    { token: getModelToken(QuestContribution.name), optional: true },
    { token: getModelToken(QuestConversionState.name), optional: true },
    { token: getModelToken(ReferralClaim.name), optional: true },
    { token: getModelToken(Brand.name), optional: true },
  ],
};
