import { Injectable, type Provider } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Connection, Model } from 'mongoose';

import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { Category } from 'src/offer/schemas/category.schema';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  PolicyIntegrityFencePort,
  type FenceEpochOutcome,
  type FenceMarkerPresence,
  type PolicyIndexInventory,
} from './policy-integrity-fence.port';
import { PolicyFenceCallerSession } from './policy-integrity-fence.session';
import {
  CATEGORY_INTEGRITY_MIGRATION_VERSION,
  CATEGORY_INTEGRITY_STATE_KEY,
} from './policy-integrity-fence.service';
import { inspectPolicyTransactionCapability } from './policy-transaction-capability';
import { PolicyCategorySource } from './schemas/policy-category-source.schema';
import { PolicyIntegrityState } from './schemas/policy-integrity-state.schema';
import { PolicyLifecycleCommand } from './schemas/policy-lifecycle-command.schema';
import { PolicyMediaAssetRegistry } from './schemas/policy-media-asset-registry.schema';
import { PolicyMediaCleanup } from './schemas/policy-media-cleanup.schema';
import { PolicyMediaWriteCommand } from './schemas/policy-media-write-command.schema';
import { Policy } from './schemas/policy.schema';

/**
 * The ready v2 marker. The same filter the service sent before the move.
 * No upsert: a missing row is `'absent'`.
 */
const READY_MARKER = {
  key: CATEGORY_INTEGRITY_STATE_KEY,
  status: 'ready' as const,
  migration_version: CATEGORY_INTEGRITY_MIGRATION_VERSION,
};

/**
 * `PolicyIntegrityFencePort` on MongoDB (#6462 Part 2). The queries are the
 * ones `PolicyIntegrityFenceService` ran itself: hello, the marker read, the
 * nine `collection.indexes()` calls, and the `write_epoch` increment.
 */
@Injectable()
export class MongoPolicyIntegrityFenceAdapter
  extends PolicyIntegrityFencePort
  implements PolicyFenceCallerSession
{
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Category.name)
    private readonly categoryModel: Model<Category>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Policy.name) private readonly policyModel: Model<Policy>,
    @InjectModel(PolicyCategorySource.name)
    private readonly sourceModel: Model<PolicyCategorySource>,
    @InjectModel(PolicyIntegrityState.name)
    private readonly stateModel: Model<PolicyIntegrityState>,
    @InjectModel(PolicyLifecycleCommand.name)
    private readonly commandModel: Model<PolicyLifecycleCommand>,
    @InjectModel(PolicyMediaWriteCommand.name)
    private readonly writeCommandModel: Model<PolicyMediaWriteCommand>,
    @InjectModel(PolicyMediaCleanup.name)
    private readonly cleanupModel: Model<PolicyMediaCleanup>,
    @InjectModel(PolicyMediaAssetRegistry.name)
    private readonly registryModel: Model<PolicyMediaAssetRegistry>,
  ) {
    super();
  }

  transactionCapability() {
    return inspectPolicyTransactionCapability(this.connection);
  }

  async readyMarker(): Promise<FenceMarkerPresence> {
    const marker = await this.stateModel.findOne(READY_MARKER).lean();
    return marker ? 'present' : 'absent';
  }

  async indexInventories(): Promise<PolicyIndexInventory[]> {
    return (await Promise.all([
      this.categoryModel.collection.indexes(),
      this.offerModel.collection.indexes(),
      this.sourceModel.collection.indexes(),
      this.stateModel.collection.indexes(),
      this.policyModel.collection.indexes(),
      this.commandModel.collection.indexes(),
      this.writeCommandModel.collection.indexes(),
      this.cleanupModel.collection.indexes(),
      this.registryModel.collection.indexes(),
    ])) as PolicyIndexInventory[];
  }

  incrementWriteEpoch(tx: TransactionToken): Promise<FenceEpochOutcome> {
    return this.writeEpoch(mongoSessionOf(tx));
  }

  incrementWriteEpochInSession(
    session: ClientSession,
  ): Promise<FenceEpochOutcome> {
    return this.writeEpoch(session);
  }

  /** The one epoch write both entry points send. */
  private async writeEpoch(session: ClientSession): Promise<FenceEpochOutcome> {
    const marker = await this.stateModel
      .findOneAndUpdate(
        READY_MARKER,
        { $inc: { write_epoch: 1 } },
        { returnDocument: 'after', session },
      )
      .lean();
    return marker ? 'incremented' : 'absent';
  }
}

export const POLICY_INTEGRITY_FENCE_PORT_PROVIDER: Provider = {
  provide: PolicyIntegrityFencePort,
  useExisting: MongoPolicyIntegrityFenceAdapter,
};

export const POLICY_FENCE_CALLER_SESSION_PROVIDER: Provider = {
  provide: PolicyFenceCallerSession,
  useExisting: MongoPolicyIntegrityFenceAdapter,
};
