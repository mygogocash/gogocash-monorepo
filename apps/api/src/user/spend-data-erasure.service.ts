import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { SpendBankConnection } from 'src/spend-data/schemas/spend-bank-connection.schema';
import { SpendCategory } from 'src/spend-data/schemas/spend-category.schema';
import { SpendImportJob } from 'src/spend-data/schemas/spend-import-job.schema';
import { SpendTx } from 'src/spend-data/schemas/spend-tx.schema';
import { SpendWallet } from 'src/spend-data/schemas/spend-wallet.schema';

import { SaltEdgeCustomerClient } from './salt-edge-customer.client';

/**
 * Account erasure of a member's GoGoSpend data (#6834 step 2).
 *
 * The Spend routes, the import worker and the bank link are gone, but the
 * five Spend collections stay until the founder decides what happens to the
 * data. While a member's rows exist, deleting their account must still erase
 * them, and revoke the Salt Edge customer a bank link left behind. This is
 * the purge the Spend import service ran (#2232), moved next to account
 * deletion with only the Salt Edge call it needs. The same reads and writes,
 * in the same order, with the same error handling; the one difference is
 * that the bank-connection model is required here, where it was optional
 * there (the module graph always supplied it).
 * `UserService.purgeDueAccountDeletions` calls it for every due account and
 * retries the account next run if it throws.
 */
@Injectable()
export class SpendDataErasureService {
  private readonly logger = new Logger(SpendDataErasureService.name);
  private readonly saltEdge: SaltEdgeCustomerClient;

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
    @Optional() saltEdge?: SaltEdgeCustomerClient,
  ) {
    this.saltEdge = saltEdge ?? new SaltEdgeCustomerClient();
  }

  /**
   * Erase every Salt Edge customer this member holds before the local rows go.
   *
   * Order matters and is the whole point: `saltedge_customer_id` lives ONLY on
   * the `spend_bank_connections` row, so deleting locally first would strand
   * the aggregator's copy with no id left to erase it by: an unreachable
   * PDPA s.33 orphan.
   *
   * A remote failure does not abort the purge. The member's right to erasure
   * of our own copy is not contingent on Salt Edge being reachable, and this
   * runs inside the account-deletion sweep, where throwing would block every
   * other member queued behind them. The orphan is logged at `error` with its
   * customer id so it can be retried by hand; `deleteCustomer` is idempotent,
   * so a retry after a partial run is safe.
   */
  private async revokeSaltEdgeCustomers(userId: Types.ObjectId): Promise<void> {
    if (!this.saltEdge.isConfigured()) return;
    const rows = await this.bankConnectionModel
      .find({ user_id: userId }, { saltedge_customer_id: 1 })
      .lean()
      .exec();
    const customerIds = [
      ...new Set(
        rows
          .map(
            (row) =>
              (row as { saltedge_customer_id?: string }).saltedge_customer_id,
          )
          .filter((id): id is string => Boolean(id?.trim())),
      ),
    ];
    for (const customerId of customerIds) {
      try {
        await this.saltEdge.deleteCustomer(customerId);
      } catch (error) {
        this.logger.error(
          `Salt Edge erasure failed for customer ${customerId} (user ${userId.toHexString()}); local rows still purged, retry by hand: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  async purgeForUser(userId: Types.ObjectId): Promise<void> {
    await this.revokeSaltEdgeCustomers(userId);
    await this.jobModel.updateMany(
      { user_id: userId, status: { $in: ['queued', 'running'] } },
      {
        $set: {
          status: 'failed',
          error_code: 'ACCOUNT_DELETED',
          finished_at: new Date(),
        },
        $unset: { payload: 1 },
      },
    );
    await Promise.all([
      this.jobModel.deleteMany({ user_id: userId }),
      this.txModel.deleteMany({ user_id: userId }),
      this.walletModel.deleteMany({ user_id: userId }),
      this.categoryModel.deleteMany({ user_id: userId }),
      this.bankConnectionModel.deleteMany({ user_id: userId }),
    ]);
  }
}
