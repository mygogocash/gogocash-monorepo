import {
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';

import {
  QUEST_TASK_V2_CANONICAL_FENCE_ID,
  QUEST_TASK_V2_REQUIRED_INDEXES,
  questTaskIndexMatches,
  type RequiredQuestTaskIndex,
} from './quest-task-index.contract';
import {
  type IdentityIndexInspection,
  type QuestTaskTransactionCapability,
  QuestTaskTransactionPort,
  type SourceConfigFenceRecord,
} from './quest-task-transaction.port';

const QUEST_TASK_V2_BASELINE_INDEXES = new Set([
  'conversions.conversion_id_1',
  // Created by the required legacy reward reconciliation before task-v2.
  'points.uniq_point_idempotency_key',
]);

type QuestTaskIndexInfo = Parameters<typeof questTaskIndexMatches>[0];

function allowedBaselineIndex(
  requirementKey: string,
  index: QuestTaskIndexInfo,
  required: RequiredQuestTaskIndex,
): boolean {
  if (questTaskIndexMatches(index, required)) return true;
  if (
    requirementKey === 'conversions.conversion_id_1' &&
    index.name === 'conversion_id_1'
  ) {
    return true;
  }
  return false;
}

function isNamespaceNotFound(error: unknown): boolean {
  const mongoError = error as { code?: unknown; codeName?: unknown };
  return (
    mongoError?.code === 26 || mongoError?.codeName === 'NamespaceNotFound'
  );
}

/**
 * MongoDB adapter for `QuestTaskTransactionPort`: inspects replica-set
 * `hello`, task-v2 identity indexes, and `quest_source_config_fence`.
 */
@Injectable()
export class MongoQuestTaskTransactionAdapter extends QuestTaskTransactionPort {
  constructor(
    @Optional() @InjectConnection() private readonly connection?: Connection,
  ) {
    super();
  }

  async capability(): Promise<QuestTaskTransactionCapability> {
    if (!this.connection?.db) {
      return {
        supported: false,
        topology: 'unavailable',
        logical_sessions: false,
      };
    }

    let hello: Record<string, unknown>;
    try {
      hello = await this.connection.db.admin().command({ hello: 1 });
    } catch {
      return {
        supported: false,
        topology: 'unavailable',
        logical_sessions: false,
      };
    }

    const topology =
      typeof hello.setName === 'string' && hello.setName
        ? 'replica-set'
        : hello.msg === 'isdbgrid'
          ? 'mongos'
          : 'standalone';
    const logicalSessions =
      typeof hello.logicalSessionTimeoutMinutes === 'number' &&
      hello.logicalSessionTimeoutMinutes > 0;
    return {
      supported:
        logicalSessions &&
        (topology === 'replica-set' || topology === 'mongos'),
      topology,
      logical_sessions: logicalSessions,
    };
  }

  async inspectIdentityIndexes(): Promise<IdentityIndexInspection> {
    if (!this.connection?.db) {
      throw new ServiceUnavailableException(
        'Quest task-v2 identity index readiness could not be verified; source mutations are blocked.',
      );
    }
    const missing: string[] = [];
    let taskV2ArtifactsDetected = false;
    const byCollection = new Map<string, RequiredQuestTaskIndex[]>();
    for (const required of QUEST_TASK_V2_REQUIRED_INDEXES) {
      const entries = byCollection.get(required.collection) ?? [];
      entries.push(required);
      byCollection.set(required.collection, entries);
    }
    for (const [collectionName, requiredIndexes] of byCollection) {
      let indexes: Array<Parameters<typeof questTaskIndexMatches>[0]> = [];
      try {
        indexes = (await this.connection.db
          .collection(collectionName)
          .indexes()) as typeof indexes;
      } catch (error) {
        if (isNamespaceNotFound(error)) {
          indexes = [];
        } else {
          throw new ServiceUnavailableException(
            'Quest task-v2 identity index readiness could not be verified; source mutations are blocked.',
          );
        }
      }
      // Collection existence is not preparation. The legacy flag-off path
      // (and Mongoose) can create quest_* collections with only `_id_` —
      // that is how #1874's 5th production release 503'd the next 51.
      // Preparation is a task-v2 index that is not an allowed baseline.
      for (const required of requiredIndexes) {
        const requirementKey = `${collectionName}.${required.name}`;
        if (!indexes.some((index) => questTaskIndexMatches(index, required))) {
          missing.push(requirementKey);
        }
        const candidates = indexes.filter(
          (index) =>
            index.name === required.name ||
            JSON.stringify(index.key) === JSON.stringify(required.key),
        );
        const onlyAllowedBaseline =
          QUEST_TASK_V2_BASELINE_INDEXES.has(requirementKey) &&
          candidates.every((index) =>
            allowedBaselineIndex(requirementKey, index, required),
          );
        if (candidates.length > 0 && !onlyAllowedBaseline) {
          taskV2ArtifactsDetected = true;
        }
      }
    }
    return { missing, taskV2ArtifactsDetected };
  }

  async readCanonicalSourceConfigFence(): Promise<SourceConfigFenceRecord | null> {
    if (!this.connection?.db) {
      throw new ServiceUnavailableException(
        'Quest task-v2 durable journal readiness is unavailable; source mutations are blocked.',
      );
    }
    try {
      return await this.connection.db
        .collection<{
          _id: string;
          fence_key?: unknown;
          revision?: unknown;
        }>('quest_source_config_fence')
        .findOne({
          $or: [
            { _id: QUEST_TASK_V2_CANONICAL_FENCE_ID },
            { fence_key: QUEST_TASK_V2_CANONICAL_FENCE_ID },
          ],
        });
    } catch (error) {
      if (isNamespaceNotFound(error)) return null;
      throw new ServiceUnavailableException(
        'Quest task-v2 durable journal readiness could not be verified; source mutations are blocked.',
      );
    }
  }
}
