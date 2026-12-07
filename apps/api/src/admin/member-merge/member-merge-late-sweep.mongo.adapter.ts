import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { User } from 'src/user/schemas/user.schema';
import { AdminActivityService } from '../activity/admin-activity.service';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  runMemberMergeLateSweep,
  type MemberMergeLateSweepResult,
} from './member-merge-late-sweep';
import { MemberMergeLateSweepPort } from './member-merge-late-sweep.port';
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

/** MongoDB provider for `MemberMergeLateSweepPort` in `AdminModule`. */
export const MEMBER_MERGE_LATE_SWEEP_PORT_PROVIDER: Provider = {
  provide: MemberMergeLateSweepPort,
  useClass: MongoMemberMergeLateSweepAdapter,
};
