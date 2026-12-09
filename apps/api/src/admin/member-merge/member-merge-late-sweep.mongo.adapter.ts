import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { User } from 'src/user/schemas/user.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  runMemberMergeLateSweep,
  type MemberMergeLateSweepResult,
} from './member-merge-late-sweep';
import { MemberMergeLateSweepPort } from './member-merge-late-sweep.port';
import { PostgresMemberMergeLateSweepAdapter } from './member-merge-late-sweep.postgres.adapter';
import { MemberMerge } from './schemas/member-merge.schema';

/**
 * MongoDB implementation of `MemberMergeLateSweepPort`: owns the four
 * `@InjectModel` handles passed into `runMemberMergeLateSweep`.
 */
@Injectable()
export class MongoMemberMergeLateSweepAdapter extends MemberMergeLateSweepPort {
  constructor(
    @InjectModel(MemberMerge.name)
    private readonly memberMergeModel: Model<MemberMerge>,
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
    private readonly adminActivity: AdminActivityService,
  ) {
    super();
  }

  sweepDue(now: Date): Promise<MemberMergeLateSweepResult> {
    return runMemberMergeLateSweep(
      {
        memberMergeModel: this.memberMergeModel,
        models: {
          users: this.userModel,
          conversions: this.conversionModel,
          walletAdjustments: this.walletAdjustmentModel,
        },
        adminActivity: this.adminActivity,
      },
      now,
    );
  }
}

/** Provider for `MemberMergeLateSweepPort` in `AdminModule` switching on `DATA_STORE`. */
export const MEMBER_MERGE_LATE_SWEEP_PORT_PROVIDER: Provider = {
  provide: MemberMergeLateSweepPort,
  useFactory: (
    pool: Pool | null | undefined,
    memberMergeModel: Model<MemberMerge> | undefined,
    userModel: Model<User> | undefined,
    conversionModel: Model<Conversion> | undefined,
    walletAdjustmentModel: Model<WalletAdjustment> | undefined,
    adminActivity: AdminActivityService,
  ): MemberMergeLateSweepPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresMemberMergeLateSweepAdapter(pool, adminActivity);
    }
    if (
      !memberMergeModel ||
      !userModel ||
      !conversionModel ||
      !walletAdjustmentModel
    ) {
      throw new Error(
        'MemberMerge, User, Conversion, and WalletAdjustment Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoMemberMergeLateSweepAdapter(
      memberMergeModel,
      userModel,
      conversionModel,
      walletAdjustmentModel,
      adminActivity,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(MemberMerge.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
    AdminActivityService,
  ],
};
