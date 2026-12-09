import { Injectable, type FactoryProvider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from '../config/data-store.config';
import { POSTGRES_POOL } from '../data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from '../data-access/transaction.mongo.adapter';
import { MissionOrder } from '../offer/schemas/missing-order.schema';
import { Conversion } from '../withdraw/schemas/conversion.schema';
import { Withdraw } from '../withdraw/schemas/withdraw.schema';

import {
  SupportInboxMemberRecordsPort,
  type SupportClaimCardRow,
  type SupportLatestConversionRow,
  type SupportOwnRecordQuery,
  type SupportStoredMemberLink,
  type SupportWithdrawalCardRow,
} from './support-inbox-member-records.port';
import { PostgresSupportInboxMemberRecordsAdapter } from './support-inbox-member-records.postgres.adapter';

/**
 * A claim in these states is an open dispute: the member's threads are kept
 * past `retain_until` until it settles. `investigating` is the legacy name of
 * `under_review` still found on migrated rows.
 */
const OPEN_DISPUTE_STATUSES = ['pending', 'under_review', 'investigating'];

/**
 * `SupportInboxMemberRecordsPort` on MongoDB: the `missionorders`,
 * `withdraws` and `conversions` collections (#6468 Part 10b). Each method
 * sends the command its service sent before the move, call for call: the
 * same model, filter, sort and projection, a lean read, and no `.exec()`.
 * Mongoose casts the filters by the schemas as before. A store failure is
 * left to throw. Nothing here writes or logs.
 */
@Injectable()
export class MongoSupportInboxMemberRecordsAdapter extends SupportInboxMemberRecordsPort {
  constructor(
    @InjectModel(MissionOrder.name)
    private readonly missingOrders: Model<MissionOrder>,
    @InjectModel(Withdraw.name)
    private readonly withdraws: Model<Withdraw>,
    @InjectModel(Conversion.name)
    private readonly conversions: Model<Conversion>,
  ) {
    super();
  }

  async findOwnClaimCard(
    query: SupportOwnRecordQuery,
  ): Promise<SupportClaimCardRow | null> {
    const row = (await this.missingOrders
      .findOne({ _id: query.recordId, user_id: query.memberId })
      .select({
        status: 1,
        currency: 1,
        purchase_date: 1,
        createdAt: 1,
        'offer_snapshot.name': 1,
      })
      .lean()) as SupportClaimCardRow | null;
    if (!row) return null;
    return {
      status: row.status,
      currency: row.currency,
      purchase_date: row.purchase_date,
      createdAt: row.createdAt,
      offer_snapshot: row.offer_snapshot,
    };
  }

  async findOwnWithdrawalCard(
    query: SupportOwnRecordQuery,
  ): Promise<SupportWithdrawalCardRow | null> {
    const row = (await this.withdraws
      .findOne({ _id: query.recordId, user_id: query.memberId })
      .select({ status: 1, currency: 1, createdAt: 1 })
      .lean()) as SupportWithdrawalCardRow | null;
    if (!row) return null;
    return {
      status: row.status,
      currency: row.currency,
      createdAt: row.createdAt,
    };
  }

  async findLatestConversion(
    memberLink: SupportStoredMemberLink,
  ): Promise<SupportLatestConversionRow | null> {
    const row = (await this.conversions
      .findOne({ user_id: memberLink })
      .sort({ datetime_conversion: -1, createdAt: -1 })
      .select({ conversion_status: 1, datetime_conversion: 1 })
      .lean()) as SupportLatestConversionRow | null;
    if (!row) return null;
    return {
      conversion_status: row.conversion_status,
      datetime_conversion: row.datetime_conversion,
    };
  }

  async countOpenClaims(memberLink: SupportStoredMemberLink): Promise<number> {
    return await this.missingOrders.countDocuments({
      user_id: memberLink,
      status: { $in: ['pending', 'under_review'] },
    });
  }

  async listMembersWithOpenDisputes(
    memberIds: readonly Types.ObjectId[],
  ): Promise<string[]> {
    // A plain filter: `investigating` is not in the schema enum, but legacy
    // rows carry it.
    const filter: Record<string, unknown> = {
      user_id: { $in: memberIds },
      status: { $in: OPEN_DISPUTE_STATUSES },
    };
    const open = (await this.missingOrders
      .find(filter)
      .select({ user_id: 1 })
      .lean()) as Array<{ user_id: Types.ObjectId }>;
    return open.map((row) => String(row.user_id));
  }
}

/** The member-records port for the support-inbox module's providers. */
export const SUPPORT_INBOX_MEMBER_RECORDS_PORT_PROVIDER: FactoryProvider<SupportInboxMemberRecordsPort> =
  {
    provide: SupportInboxMemberRecordsPort,
    inject: [
      { token: POSTGRES_POOL, optional: true },
      { token: getModelToken(MissionOrder.name), optional: true },
      { token: getModelToken(Withdraw.name), optional: true },
      { token: getModelToken(Conversion.name), optional: true },
    ],
    useFactory: (
      pool: Pool | null | undefined,
      missingOrders: Model<MissionOrder> | undefined,
      withdraws: Model<Withdraw> | undefined,
      conversions: Model<Conversion> | undefined,
    ): SupportInboxMemberRecordsPort => {
      if (resolveDataStoreConfig(process.env).store === 'postgres') {
        if (!pool) {
          throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
        }
        return new PostgresSupportInboxMemberRecordsAdapter(pool);
      }
      if (!missingOrders || !withdraws || !conversions) {
        throw new Error(
          'Member-record models are missing for MongoDB support-inbox.',
        );
      }
      return new MongoSupportInboxMemberRecordsAdapter(
        missingOrders,
        withdraws,
        conversions,
      );
    },
  };
