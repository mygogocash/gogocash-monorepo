import mongoose from 'mongoose';
import { ObjectId, type Db } from 'mongodb';

import type { LegacyRewardBackfillOperation } from './legacy-reward-reconciliation';
import { MongoLegacyRewardReconciliationStore } from './legacy-reward-reconciliation.mongo';
import type {
  LegacyRewardTierBackfillStore,
  LegacyTierBackfillQuestSnapshot,
  LegacyTierBackfillSnapshot,
} from './legacy-reward-tier-backfill';

/**
 * The narrow store behind the tier backfill: reads only the quests the
 * evidence names, and DELEGATES compareAndSet to the reconciliation's store so
 * there is exactly one implementation of the absent/$exists and unset
 * semantics on this money path — two copies would drift, and drift in a CAS
 * gate is how a guard stops guarding.
 */
export class MongoLegacyRewardTierBackfillStore implements LegacyRewardTierBackfillStore {
  private readonly reconciliationStore: MongoLegacyRewardReconciliationStore;

  constructor(private readonly db: Db) {
    this.reconciliationStore = new MongoLegacyRewardReconciliationStore(db);
  }

  async readSnapshot(questIds: string[]): Promise<LegacyTierBackfillSnapshot> {
    const rows = await this.db
      .collection('quests')
      .find(
        {
          _id: mongoose.trusted({
            $in: questIds.map((id) => new ObjectId(id)),
          }),
        },
        {
          projection: {
            status: 1,
            reward_model: 1,
            start_date: 1,
            end_date: 1,
            rewards: 1,
            legacy_payout_reconciliation_status: 1,
            legacy_payout_reconciliation_version: 1,
            legacy_reward_tier_backfill_run_id: 1,
            legacy_reward_tier_backfill_source: 1,
            legacy_reward_tier_backfill_at: 1,
            legacy_reward_tier_backfill_evidence_checksum: 1,
          },
        },
      )
      .toArray();
    return {
      quests: rows.map(
        (row) =>
          ({
            ...row,
            _id: String(row._id),
          }) as LegacyTierBackfillQuestSnapshot,
      ),
    };
  }

  compareAndSet(operation: LegacyRewardBackfillOperation): Promise<boolean> {
    return this.reconciliationStore.compareAndSet(operation);
  }
}
