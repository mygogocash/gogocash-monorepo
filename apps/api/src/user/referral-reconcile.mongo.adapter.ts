import { Injectable, Optional, type Provider } from '@nestjs/common';
import {
  InjectConnection,
  InjectModel,
  getConnectionToken,
  getModelToken,
} from '@nestjs/mongoose';
import { Types, type Connection, type Model } from 'mongoose';
import type { Pool } from 'pg';

import { normalizeReferralCode } from 'src/common/referral-code';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  postgresTransactionClient,
  type PostgresTransactionClient,
} from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  POSTGRES_CLIENT_MISSING_MESSAGE,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import {
  QuestOutbox,
  type QuestOutboxDocument,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';

import { storedObjectId } from './merged-account';
import type { InviterRow } from './referral-chain';
import { NO_INVITER_YET } from './referral-claim-settle';
import {
  type ReferralMemberStep,
  recordReferralMemberStep,
} from './referral-member-step';
import { NO_MERGE_POINTER } from './referral-reconcile';
import {
  type ReconcileFriendState,
  type ReconcileUserCandidate,
  type ReconcileVisitCandidate,
  ReferralReconcilePort,
} from './referral-reconcile.port';
import { ReferralClaim } from './schemas/referral-claim.schema';
import { ReferralFunnelDay } from './schemas/referral-funnel-day.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { User } from './schemas/user.schema';

/**
 * `ReferralReconcilePort` on MongoDB (Wave 4D-4c).
 *
 * Wraps the existing Mongoose connection and optional models so
 * `ReferralReconcileService` carries zero `@InjectModel` or `@InjectConnection`
 * decorators.
 */
@Injectable()
export class MongoReferralReconcileAdapter extends ReferralReconcilePort {
  constructor(
    @Optional()
    @InjectConnection()
    private readonly connection?: Connection,
    @Optional()
    @InjectModel(User.name)
    private readonly userModel?: Model<User>,
    @Optional()
    @InjectModel(ReferralVisit.name)
    private readonly visitModel?: Model<ReferralVisit>,
    @Optional()
    @InjectModel(ReferralClaim.name)
    private readonly claimModel?: Model<ReferralClaim>,
    @Optional()
    @InjectModel(ReferralFunnelDay.name)
    private readonly funnelModel?: Model<ReferralFunnelDay>,
    @Optional()
    @InjectModel(QuestOutbox.name)
    private readonly questOutboxModel?: Model<QuestOutboxDocument>,
  ) {
    super();
  }

  isReady(): boolean {
    return Boolean(
      this.userModel && this.visitModel && this.claimModel && this.funnelModel,
    );
  }

  async findConvertedVisitsWithReferralCode(
    limit: number,
  ): Promise<ReconcileVisitCandidate[]> {
    if (!this.visitModel) return [];
    const rows = (await this.visitModel
      .find({
        converted_user_id: { $ne: null },
        referral_code: { $type: 'string', $gt: '' },
      })
      .limit(limit)
      .lean()
      .exec()) as Array<{ converted_user_id?: unknown }>;
    return rows
      .map((row) => toObjectId(row.converted_user_id))
      .filter((id): id is Types.ObjectId => id !== null)
      .map((converted_user_id) => ({ converted_user_id }));
  }

  async findUsersWithoutInviter(
    candidateIds: Types.ObjectId[],
    limit: number,
  ): Promise<ReconcileUserCandidate[]> {
    if (!this.userModel || candidateIds.length === 0) return [];
    // A closed (merged) member is left out before the limit (#9000), whatever
    // its pointer holds (`NO_MERGE_POINTER`). The repair never writes to one,
    // so it would hold the same place every night.
    const rows = (await this.userModel
      .find({
        _id: { $in: candidateIds },
        $or: NO_INVITER_YET,
        ...NO_MERGE_POINTER,
      })
      .limit(limit)
      .lean()
      .exec()) as unknown as Array<Record<string, unknown>>;
    return rows.flatMap((row) => {
      const id = toObjectId(row._id);
      if (!id) return [];
      return [
        {
          _id: id,
          createdAt: row.createdAt instanceof Date ? row.createdAt : undefined,
          referred_by:
            typeof row.referred_by === 'string'
              ? row.referred_by
              : row.referred_by === null
                ? null
                : undefined,
          // As stored, so the repair's own check still sees one (#9000).
          ...(row.merged_into_user_id === undefined
            ? {}
            : { merged_into_user_id: row.merged_into_user_id }),
        },
      ];
    });
  }

  async findVisitsByConvertedUserId(
    friendId: Types.ObjectId,
  ): Promise<Array<Record<string, unknown>>> {
    if (!this.visitModel) return [];
    return (await this.visitModel
      .find({ converted_user_id: friendId })
      .lean()
      .exec()) as unknown as Array<Record<string, unknown>>;
  }

  async resolveCode(code: string): Promise<string | null> {
    if (!this.userModel) return null;
    const raw = code.trim();
    try {
      if (raw.length === 24 && Types.ObjectId.isValid(raw)) {
        const byId = await this.userModel
          .findById(raw)
          .select('_id')
          .lean()
          .exec();
        return byId ? String((byId as { _id: unknown })._id) : null;
      }
      const normalized = normalizeReferralCode(raw);
      if (!normalized) return null;
      const owner = await this.userModel
        .findOne({ referral_code: normalized })
        .select('_id')
        .lean()
        .exec();
      return owner ? String((owner as { _id: unknown })._id) : null;
    } catch {
      return null;
    }
  }

  async readInviterLink(userId: string): Promise<InviterRow | null> {
    const id = storedObjectId(userId);
    if (!this.userModel || !id) return null;
    return (await this.userModel
      .findById(id)
      .select('_id referred_by merged_into_user_id')
      .lean()
      .exec()) as InviterRow | null;
  }

  async setInviterIfUnset(
    friendId: Types.ObjectId,
    inviterId: string,
  ): Promise<boolean> {
    if (!this.userModel) return false;
    const result = await this.userModel.updateOne(
      { _id: friendId, $or: NO_INVITER_YET },
      { $set: { referred_by: inviterId } },
    );
    return (result?.modifiedCount ?? 0) > 0;
  }

  async clearInviterIfStill(
    friendId: Types.ObjectId,
    inviterId: string,
  ): Promise<boolean> {
    if (!this.userModel) return false;
    const result = await this.userModel.updateOne(
      { _id: friendId, referred_by: inviterId },
      { $unset: { referred_by: '' } },
    );
    return (result?.modifiedCount ?? 0) > 0;
  }

  async upsertQuestOutboxRepaired(
    doc: Record<string, unknown>,
  ): Promise<boolean> {
    if (!this.questOutboxModel) return false;
    await this.questOutboxModel.updateOne(
      {
        source_type: doc.source_type,
        source_event_id: doc.source_event_id,
      },
      { $setOnInsert: doc },
      { upsert: true },
    );
    return true;
  }

  async createApprovedClaim(doc: Record<string, unknown>): Promise<void> {
    if (!this.claimModel) return;
    await this.claimModel.create(doc);
  }

  async distinctConvertedUserIds(): Promise<Types.ObjectId[]> {
    if (!this.visitModel) return [];
    const ids = await this.visitModel.distinct('converted_user_id', {
      converted_user_id: { $exists: true },
    });
    return (ids ?? [])
      .map((id) => toObjectId(id))
      .filter((id): id is Types.ObjectId => id !== null);
  }

  async friendState(friendId: Types.ObjectId): Promise<ReconcileFriendState> {
    const db = this.connection?.db;
    if (!db || !this.userModel) {
      return {
        activated: false,
        conversionApproved: false,
        phoneVerified: false,
      };
    }

    const [member, activation, conversion] = await Promise.all([
      this.userModel
        .findById(friendId)
        .select('verified_phone_e164')
        .lean()
        .exec(),
      db.collection('affiliate_mint_reservations').findOne({
        status: { $in: ['provider_succeeded', 'committed'] },
        user_id: friendId,
      }),
      db.collection('conversions').findOne({
        conversion_status: { $in: ['approved', 'paid'] },
        user_id: friendId,
      }),
    ]);

    return {
      activated: Boolean(activation),
      conversionApproved: Boolean(conversion),
      phoneVerified: Boolean(
        (member as { verified_phone_e164?: unknown } | null)
          ?.verified_phone_e164,
      ),
    };
  }

  async recordReferralMemberStep(input: {
    now?: Date;
    step: ReferralMemberStep;
    userId: Types.ObjectId;
  }): Promise<void> {
    if (!this.funnelModel || !this.visitModel) return;
    await recordReferralMemberStep(
      {
        funnelModel: this.funnelModel as never,
        visitModel: this.visitModel as never,
      },
      input,
    );
  }
}

function toObjectId(value: unknown): Types.ObjectId | null {
  if (value instanceof Types.ObjectId) return value;
  const raw = typeof value === 'string' ? value.trim() : '';
  return Types.ObjectId.isValid(raw) ? new Types.ObjectId(raw) : null;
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

export const REFERRAL_RECONCILE_PORT_PROVIDER: Provider = {
  provide: ReferralReconcilePort,
  useFactory: async (
    pool?: Pool | null,
    connection?: Connection,
    userModel?: Model<User>,
    visitModel?: Model<ReferralVisit>,
    claimModel?: Model<ReferralClaim>,
    funnelModel?: Model<ReferralFunnelDay>,
    questOutboxModel?: Model<QuestOutboxDocument>,
  ): Promise<ReferralReconcilePort> => {
    if (!usesPostgres()) {
      return new MongoReferralReconcileAdapter(
        connection,
        userModel,
        visitModel,
        claimModel,
        funnelModel,
        questOutboxModel,
      );
    }
    const client = await sharedClient(pool);
    const { PostgresReferralReconcileAdapter } =
      require('./referral-reconcile.postgres.adapter') as typeof import('./referral-reconcile.postgres.adapter');
    return new PostgresReferralReconcileAdapter(client);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getConnectionToken(), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(ReferralVisit.name), optional: true },
    { token: getModelToken(ReferralClaim.name), optional: true },
    { token: getModelToken(ReferralFunnelDay.name), optional: true },
    { token: getModelToken(QuestOutbox.name), optional: true },
  ],
};
