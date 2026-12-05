import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';

import { SpendBankConnection } from 'src/spend-data/schemas/spend-bank-connection.schema';
import { SpendCategory } from 'src/spend-data/schemas/spend-category.schema';
import { SpendImportJob } from 'src/spend-data/schemas/spend-import-job.schema';
import { SpendTx } from 'src/spend-data/schemas/spend-tx.schema';
import { SpendWallet } from 'src/spend-data/schemas/spend-wallet.schema';

import {
  SpendDataErasurePort,
  type SpendSaltEdgeCustomerRef,
} from './spend-data-erasure.port';

/**
 * `SpendDataErasurePort` on MongoDB (#6404 Part 7), the only file that
 * injects the five Spend models for account erasure.
 *
 * Each method sends what SpendDataErasureService sent before the move: the
 * same filters, projection, update and argument counts, `.lean().exec()` on
 * the read, bare awaits on the writes, and the five deletes started together
 * in one `Promise.all`. Nothing is caught: a store error reaches the caller
 * as the same object. Each model is called through the injected value, so a
 * stand-in behind a model token meets every call.
 */
@Injectable()
export class MongoSpendDataErasureAdapter extends SpendDataErasurePort {
  constructor(
    @InjectModel(SpendImportJob.name)
    private readonly jobModel: Model<SpendImportJob>,
    @InjectModel(SpendWallet.name)
    private readonly walletModel: Model<SpendWallet>,
    @InjectModel(SpendCategory.name)
    private readonly categoryModel: Model<SpendCategory>,
    @InjectModel(SpendTx.name)
    private readonly txModel: Model<SpendTx>,
    @InjectModel(SpendBankConnection.name)
    private readonly bankConnectionModel: Model<SpendBankConnection>,
  ) {
    super();
  }

  async findSaltEdgeCustomerRefs(
    userId: Types.ObjectId,
  ): Promise<SpendSaltEdgeCustomerRef[]> {
    return this.bankConnectionModel
      .find({ user_id: userId }, { saltedge_customer_id: 1 })
      .lean<SpendSaltEdgeCustomerRef[]>()
      .exec();
  }

  async failInFlightImportJobs(
    userId: Types.ObjectId,
    finishedAt: Date,
  ): Promise<void> {
    await this.jobModel.updateMany(
      { user_id: userId, status: { $in: ['queued', 'running'] } },
      {
        $set: {
          status: 'failed',
          error_code: 'ACCOUNT_DELETED',
          finished_at: finishedAt,
        },
        $unset: { payload: 1 },
      },
    );
  }

  async deleteAllForMember(userId: Types.ObjectId): Promise<void> {
    await Promise.all([
      this.jobModel.deleteMany({ user_id: userId }),
      this.txModel.deleteMany({ user_id: userId }),
      this.walletModel.deleteMany({ user_id: userId }),
      this.categoryModel.deleteMany({ user_id: userId }),
      this.bankConnectionModel.deleteMany({ user_id: userId }),
    ]);
  }
}

/** The erasure port, on MongoDB, for UserModule's providers. */
export const SPEND_DATA_ERASURE_PORT_PROVIDER: Provider = {
  provide: SpendDataErasurePort,
  useClass: MongoSpendDataErasureAdapter,
};
