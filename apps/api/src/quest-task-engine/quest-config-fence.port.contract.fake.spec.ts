import { Types } from 'mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { QuestConfigFencePort } from './quest-config-fence.port';
import {
  describeQuestConfigFencePortContract,
  fenceFixtures,
  storedFreeze,
  type FenceFixtures,
} from './quest-config-fence.port.contract';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID as FENCE_ID } from './quest-task-index.contract';

function between(value: Date, start: Date, end: Date): boolean {
  return value >= start && value <= end;
}

let committed = fenceFixtures();
const transactions = new WeakMap<TransactionToken, FenceFixtures>();

function rowsFor(tx?: TransactionToken) {
  return tx ? transactions.get(tx)! : committed;
}

function canonicalFence(rows: FenceFixtures) {
  return rows.fences.find(
    (row) => row._id === FENCE_ID && row.fence_key === FENCE_ID,
  );
}

class FakeQuestConfigFence extends QuestConfigFencePort {
  async readSourceFence(tx: TransactionToken) {
    const row = canonicalFence(rowsFor(tx));
    return row ? { ...row } : null;
  }

  async advanceSourceFence(revision: number, tx: TransactionToken) {
    const row = canonicalFence(rowsFor(tx));
    if (!row || row.revision !== revision) return false;
    row.revision += 1;
    return true;
  }

  private eligible(at: Date, tx?: TransactionToken) {
    return rowsFor(tx).quests.filter(
      (row) =>
        row.reward_model === 'task_v2' &&
        row.publication_status !== 'draft' &&
        between(at, row.start_date, row.end_date),
    );
  }

  async findFreezeCandidates(at: Date, tx: TransactionToken) {
    return this.eligible(at, tx).map((row) => ({
      _id: new Types.ObjectId(row._id),
      config_revision: row.config_revision ?? 0,
      // Hydration preserves stored null even though the port type is optional Date.
      task_v2_state_frozen_at: row.task_v2_state_frozen_at as Date | undefined,
    }));
  }

  async freezeQuest(
    id: Types.ObjectId,
    revision: number,
    at: Date,
    frozenAt: Date,
    tx: TransactionToken,
  ) {
    const row = this.eligible(at, tx).find(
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

  async readConfigWindow(id: Types.ObjectId, tx: TransactionToken) {
    const row = rowsFor(tx).quests.find((quest) => quest._id === String(id));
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
      task_v2_state_frozen_at: task_v2_state_frozen_at as Date | undefined,
      task_v2_state_frozen_reason,
    };
  }

  async hasProgress(id: Types.ObjectId, tx: TransactionToken) {
    return rowsFor(tx).progress.some((row) => row.quest_id === String(id));
  }

  async hasAward(id: string, tx: TransactionToken) {
    return rowsFor(tx).points.some((row) =>
      row.idempotency_key.startsWith(`quest:${id}:task:`),
    );
  }

  async hasAccountSource(start: Date, end: Date, tx: TransactionToken) {
    return rowsFor(tx).accounts.some((row) =>
      between(row.occurred_at, start, end),
    );
  }

  async hasConversionSource(start: Date, end: Date, tx: TransactionToken) {
    return rowsFor(tx).conversions.some(
      (row) =>
        row.quarantined !== true &&
        between(row.current.datetime_conversion, start, end),
    );
  }
}

describeQuestConfigFencePortContract('QuestConfigFencePort stand-in', () => ({
  port: () => new FakeQuestConfigFence(),
  async reset(overrides) {
    committed = structuredClone({ ...fenceFixtures(), ...overrides });
  },
  async run(work) {
    const tx: TransactionToken = { kind: 'transaction-token' };
    const working = structuredClone(committed);
    transactions.set(tx, working);
    try {
      const result = await work(tx);
      committed = working;
      return result;
    } finally {
      transactions.delete(tx);
    }
  },
  async insert(rows, tx) {
    const working = rowsFor(tx);
    working.fences.push(...structuredClone(rows.fences ?? []));
    working.quests.push(...structuredClone(rows.quests ?? []));
    working.progress.push(...structuredClone(rows.progress ?? []));
    working.points.push(...structuredClone(rows.points ?? []));
    working.accounts.push(...structuredClone(rows.accounts ?? []));
    working.conversions.push(...structuredClone(rows.conversions ?? []));
  },
  async storedFences() {
    return [...committed.fences].sort((a, b) => a._id.localeCompare(b._id));
  },
  async storedFreeze(id) {
    return storedFreeze(committed.quests.find((row) => row._id === id) ?? null);
  },
}));
