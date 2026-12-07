import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import type {
  AdminActivityService,
  AppendActivityInput,
} from 'src/admin/activity/admin-activity.service';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import {
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import type { FeeRate } from 'src/withdraw/schemas/feeRate.schema';

import {
  ReferralProgrammePort,
  type ReferralProgrammeStartLineField,
  type ReferralProgrammeUpdateSpec,
} from './referral-programme.port';
import { PostgresReferralProgrammeAdapter } from './referral-programme.postgres.adapter';
import { ReferralProgramme } from './schemas/referral-programme.schema';

@Injectable()
export class MongoReferralProgrammeAdapter extends ReferralProgrammePort {
  constructor(
    @InjectModel('FeeRate')
    private readonly feeRateModel: Model<FeeRate>,
    @InjectModel(ReferralProgramme.name)
    private readonly programmeModel: Model<ReferralProgramme>,
  ) {
    super();
  }

  async readReferralBonusPercent(): Promise<number | null> {
    const row = (await this.feeRateModel
      .findOne()
      .select('referral_bonus_percent')
      .lean()) as { referral_bonus_percent?: unknown } | null;
    const value = row?.referral_bonus_percent;
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  }

  async readProgrammeRow(): Promise<Record<string, unknown> | null> {
    return (await this.programmeModel.findOne().lean()) as unknown as Record<
      string,
      unknown
    > | null;
  }

  async ensureSingletonAndSetStartLine(
    singletonKey: string,
    field: ReferralProgrammeStartLineField,
    stamp: Date,
  ): Promise<Date | null> {
    try {
      await this.programmeModel.updateOne(
        {},
        { $set: { singleton_key: singletonKey } },
        { upsert: true },
      );
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
    }

    await this.programmeModel.updateOne(
      { [field]: null },
      { $set: { [field]: stamp } },
    );

    const row = (await this.programmeModel
      .findOne()
      .lean()) as unknown as Record<string, unknown> | null;
    const raw = row?.[field];
    return raw instanceof Date && !Number.isNaN(raw.getTime()) ? raw : null;
  }

  async updateProgramme(params: {
    filterVersion?: Date;
    update: ReferralProgrammeUpdateSpec;
    tx?: TransactionToken;
  }): Promise<{ matchedCount: number }> {
    const filter: Record<string, unknown> = params.filterVersion
      ? { updatedAt: params.filterVersion }
      : {};
    const options: Record<string, unknown> = {
      upsert: !params.filterVersion,
    };
    if (params.tx) {
      options.session = mongoSessionOf(params.tx);
    }
    const result = await this.programmeModel.updateOne(
      filter,
      params.update,
      options,
    );
    return { matchedCount: result?.matchedCount ?? 0 };
  }

  async updateProgrammeReturningPauseBefore(params: {
    filterVersion?: Date;
    update: ReferralProgrammeUpdateSpec;
    tx: TransactionToken;
  }): Promise<{ matched: boolean; beforePaused: boolean }> {
    const filter: Record<string, unknown> = params.filterVersion
      ? { updatedAt: params.filterVersion }
      : {};
    const before = (await this.programmeModel
      .findOneAndUpdate(filter, params.update, {
        upsert: !params.filterVersion,
        session: mongoSessionOf(params.tx),
        returnDocument: 'before',
      })
      .lean()) as { referral_bonus_paused?: unknown } | null;
    return {
      matched: Boolean(before),
      beforePaused: before?.referral_bonus_paused === true,
    };
  }

  async recordUpdatedAudit(params: {
    adminActivity: AdminActivityService;
    entry: AppendActivityInput;
    tx: TransactionToken;
  }): Promise<void> {
    await params.adminActivity.appendRequired(
      params.entry,
      mongoSessionOf(params.tx),
    );
  }
}

export const REFERRAL_PROGRAMME_PORT_PROVIDER: Provider = {
  provide: ReferralProgrammePort,
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken('FeeRate'), optional: true },
    { token: getModelToken(ReferralProgramme.name), optional: true },
  ],
  useFactory: (
    pool?: Pool,
    feeRateModel?: Model<FeeRate>,
    programmeModel?: Model<ReferralProgramme>,
  ): ReferralProgrammePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresReferralProgrammeAdapter(pool);
    }
    if (!feeRateModel || !programmeModel) {
      throw new Error(
        'MongoReferralProgrammeAdapter requires FeeRate and ReferralProgramme models when DATA_STORE is not postgres.',
      );
    }
    return new MongoReferralProgrammeAdapter(feeRateModel, programmeModel);
  },
};
