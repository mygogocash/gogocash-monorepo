import { Injectable } from '@nestjs/common';
import type { ClientSession } from 'mongoose';
import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { QuestConfigFencePort } from './quest-config-fence.port';
import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from './quest-task-index.contract';

function isTransactionToken(value: unknown): value is TransactionToken {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'transaction-token'
  );
}

function resolveFenceTx(
  sessionOrTx: ClientSession | TransactionToken | undefined,
): TransactionToken | undefined {
  if (!sessionOrTx) return undefined;
  return isTransactionToken(sessionOrTx)
    ? sessionOrTx
    : mongoTokenFor(sessionOrTx);
}

@Injectable()
export class QuestRevisionFenceService {
  constructor(private readonly fencePort: QuestConfigFencePort) {}

  async touchSourceConfigFenceInSession(
    session: ClientSession | TransactionToken | undefined,
  ): Promise<void> {
    const tx = resolveFenceTx(session);
    const fence = await this.fencePort.readSourceFence(tx);
    if (
      !fence ||
      fence._id !== QUEST_TASK_V2_CANONICAL_FENCE_ID ||
      fence.fence_key !== QUEST_TASK_V2_CANONICAL_FENCE_ID ||
      typeof fence.revision !== 'number' ||
      !Number.isSafeInteger(fence.revision) ||
      fence.revision < 0 ||
      fence.revision >= Number.MAX_SAFE_INTEGER
    ) {
      throw new Error(
        'Quest source/config transaction fence was not acquired.',
      );
    }
    if (!(await this.fencePort.advanceSourceFence(fence.revision, tx))) {
      throw new Error(
        'Quest source/config transaction fence was not acquired.',
      );
    }
  }

  /**
   * Freeze only campaigns that can consume this immutable source fact. This
   * runs inside the account/conversion source transaction; a racing config CAS
   * writes the same Quest document, so MongoDB commits one revision and retries
   * the other instead of emitting an event against an unfenced configuration.
   */
  async freezeMatchingInSession(
    qualifyingAt: Date,
    session: ClientSession | TransactionToken | undefined,
  ): Promise<number> {
    const tx = resolveFenceTx(session);
    await this.touchSourceConfigFenceInSession(tx);
    const candidates = await this.fencePort.findFreezeCandidates(
      qualifyingAt,
      tx,
    );
    let newlyFrozen = 0;
    for (const quest of candidates) {
      if (quest.task_v2_state_frozen_at) continue;
      const revision = Number(quest.config_revision ?? 0);
      const matched = await this.fencePort.freezeQuest(
        quest._id,
        revision,
        qualifyingAt,
        new Date(),
        tx,
      );
      if (matched) newlyFrozen += 1;
    }
    return newlyFrozen;
  }
}
