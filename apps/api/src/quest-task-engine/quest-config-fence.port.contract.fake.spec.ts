import { Types } from 'mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { QuestConfigFencePort } from './quest-config-fence.port';
import {
  describeQuestConfigFencePortContract,
  fenceFixtures,
  type FenceFixtures,
} from './quest-config-fence.port.contract';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID as FENCE_ID } from './quest-task-index.contract';

function between(value: Date, start: Date, end: Date): boolean {
  return value >= start && value <= end;
}

class FakeQuestConfigFence extends QuestConfigFencePort {
  constructor(private readonly rows: FenceFixtures) {
    super();
  }

  async readSourceFence() {
    return (
      this.rows.fences.find(
        (row) => row._id === FENCE_ID && row.fence_key === FENCE_ID,
      ) ?? null
    );
  }

  async advanceSourceFence(revision: number) {
    const row = await this.readSourceFence();
    if (!row || row.revision !== revision) return false;
    row.revision += 1;
    return true;
  }

  private eligible(at: Date) {
    return this.rows.quests.filter(
      (row) =>
        row.reward_model === 'task_v2' &&
        row.publication_status !== 'draft' &&
        between(at, row.start_date, row.end_date),
    );
  }

  async findFreezeCandidates(at: Date) {
    return this.eligible(at).map((row) => ({
      _id: new Types.ObjectId(row._id),
      config_revision: row.config_revision,
      task_v2_state_frozen_at: row.task_v2_state_frozen_at,
    }));
  }

  async freezeQuest(
    id: Types.ObjectId,
    revision: number,
    at: Date,
    frozenAt: Date,
  ) {
    const row = this.eligible(at).find(
      (quest) =>
        quest._id === String(id) &&
        quest.config_revision === revision &&
        quest.task_v2_state_frozen_at == null,
    );
    if (!row) return false;
    Object.assign(row, {
      task_v2_state_frozen_at: frozenAt,
      task_v2_state_frozen_revision: revision,
      task_v2_state_frozen_reason: 'outbox',
    });
    return true;
  }

  async readConfigWindow(id: Types.ObjectId) {
    const row = this.rows.quests.find((quest) => quest._id === String(id));
    if (!row) return null;
    const {
      start_date,
      end_date,
      task_v2_state_frozen_at,
      task_v2_state_frozen_reason,
    } = row;
    return {
      start_date,
      end_date,
      task_v2_state_frozen_at,
      task_v2_state_frozen_reason,
    };
  }

  async hasProgress(id: Types.ObjectId) {
    return this.rows.progress.some((row) => row.quest_id === String(id));
  }

  async hasAward(id: string) {
    return this.rows.points.some((row) =>
      row.idempotency_key.startsWith(`quest:${id}:task:`),
    );
  }

  async hasAccountSource(start: Date, end: Date) {
    return this.rows.accounts.some((row) =>
      between(row.occurred_at, start, end),
    );
  }

  async hasConversionSource(start: Date, end: Date) {
    return this.rows.conversions.some(
      (row) =>
        row.quarantined !== true &&
        between(row.current.datetime_conversion, start, end),
    );
  }
}

let rows = fenceFixtures();
const tx: TransactionToken = { kind: 'transaction-token' };
describeQuestConfigFencePortContract('QuestConfigFencePort stand-in', () => ({
  port: () => new FakeQuestConfigFence(rows),
  async reset() {
    rows = fenceFixtures();
  },
  async run(work) {
    const before = structuredClone(rows);
    try {
      return await work(tx);
    } catch (error) {
      rows = before;
      throw error;
    }
  },
  async stored() {
    const quest = rows.quests[4];
    return {
      revision: rows.fences[1].revision,
      frozenAt: quest.task_v2_state_frozen_at,
      frozenRevision: quest.task_v2_state_frozen_revision,
      frozenReason: quest.task_v2_state_frozen_reason,
    };
  },
}));
