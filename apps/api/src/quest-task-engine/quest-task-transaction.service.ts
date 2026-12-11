import {
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Connection } from 'mongoose';

import { QUEST_TASK_V2_CANONICAL_FENCE_ID } from './quest-task-index.contract';
import { MongoQuestTaskTransactionAdapter } from './quest-task-transaction.mongo.adapter';
import {
  type IdentityIndexInspection,
  type QuestTaskTransactionCapability,
  QuestTaskTransactionPort,
  type SourceConfigFenceRecord,
} from './quest-task-transaction.port';
import { isQuestTaskV2Enabled } from './quest-task-v2-enabled';

export type { QuestTaskTransactionCapability };

/**
 * How long a verified readiness result is reused.
 *
 * The outbox drain calls assertReady up to 20 times a second per process and
 * every conversion ingest and sign-up calls it once. Each check is a `hello`,
 * one listIndexes per task-v2 collection and a fence read. Topology, indexes
 * and the fence change only through controlled migrations, so reusing a
 * success for 30 s delays noticing drift by at most that long. Failures are
 * never reused.
 */
const QUEST_TASK_READINESS_TTL_MS = 30_000;

/**
 * How long callers wait on one check still in flight. A check normally takes
 * milliseconds; one stuck on a dead socket must not hold every sign-up and
 * ingest in the process, so after this the next caller starts its own.
 */
const QUEST_TASK_READINESS_IN_FLIGHT_MS = 10_000;

@Injectable()
export class QuestTaskTransactionService {
  /** The last readiness check, reused until `expiresAt`. */
  private readiness?: {
    capability: Promise<QuestTaskTransactionCapability>;
    expiresAt: number;
  };

  private fallbackPort?: QuestTaskTransactionPort;

  constructor(
    @Optional() private readonly legacyConnection?: Connection,
    @Optional() private readonly readinessPort?: QuestTaskTransactionPort,
  ) {}

  private get port(): QuestTaskTransactionPort {
    if (this.readinessPort) return this.readinessPort;
    if (!this.fallbackPort) {
      this.fallbackPort = new MongoQuestTaskTransactionAdapter(
        this.legacyConnection,
      );
    }
    return this.fallbackPort;
  }

  get enabled(): boolean {
    return isQuestTaskV2Enabled();
  }

  /**
   * Once the controlled index migration has created the canonical fence, all
   * source facts must continue through the durable journal even when award
   * evaluation is disabled. Before preparation, flag-off environments retain
   * the standalone-compatible legacy path.
   */
  async durableJournalRequired(): Promise<boolean> {
    const fence = await this.port.readCanonicalSourceConfigFence();
    if (fence) {
      this.assertCanonicalSourceConfigFenceIsValid(fence);
      return true;
    }
    if (this.enabled) {
      throw new ServiceUnavailableException(
        'Quest task-v2 canonical source/config fence is missing after task-v2 preparation; source mutations are blocked.',
      );
    }
    try {
      const indexInspection = await this.inspectIdentityIndexes();
      if (!indexInspection.taskV2ArtifactsDetected) {
        // An untouched database has neither task-v2 indexes nor its fence, so
        // retaining the legacy source path is safe until migration starts.
        return false;
      }
      throw new ServiceUnavailableException(
        'Quest task-v2 canonical source/config fence is missing after task-v2 preparation; source mutations are blocked.',
      );
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException(
        'Quest task-v2 durable journal readiness could not be verified; source mutations are blocked.',
      );
    }
  }

  async capability(): Promise<QuestTaskTransactionCapability> {
    return this.port.capability();
  }

  /**
   * Throws unless topology, identity indexes and the canonical fence are ready.
   * A success is reused for QUEST_TASK_READINESS_TTL_MS. Concurrent callers
   * share one check for up to QUEST_TASK_READINESS_IN_FLIGHT_MS; a failure is
   * dropped so the next call checks again.
   */
  assertReady(): Promise<QuestTaskTransactionCapability> {
    const now = Date.now();
    if (this.readiness && this.readiness.expiresAt > now) {
      return this.readiness.capability;
    }
    const entry = {
      capability: this.verifyReady(),
      expiresAt: now + QUEST_TASK_READINESS_IN_FLIGHT_MS,
    };
    this.readiness = entry;
    entry.capability.then(
      () => {
        entry.expiresAt = Date.now() + QUEST_TASK_READINESS_TTL_MS;
      },
      () => {
        if (this.readiness === entry) this.readiness = undefined;
      },
    );
    return entry.capability;
  }

  private async verifyReady(): Promise<QuestTaskTransactionCapability> {
    const capability = await this.capability();
    if (!capability.logical_sessions) {
      throw new ServiceUnavailableException(
        'Quest task-v2 requires MongoDB logical sessions before any source mutation.',
      );
    }
    if (
      capability.topology !== 'replica-set' &&
      capability.topology !== 'mongos' &&
      capability.topology !== 'postgres'
    ) {
      throw new ServiceUnavailableException(
        'Quest task-v2 requires a MongoDB replica set or mongos; standalone topology is blocked before mutation.',
      );
    }
    await this.assertIdentityIndexesReady();
    await this.assertCanonicalSourceConfigFenceReady();
    return capability;
  }

  private async assertIdentityIndexesReady(): Promise<void> {
    const { missing } = await this.inspectIdentityIndexes();
    if (missing.length > 0) {
      throw new ServiceUnavailableException(
        `Quest task-v2 identity index preflight failed (${missing.join(', ')}). Run the controlled task-v2 index migrations before enabling source mutations.`,
      );
    }
  }

  private async inspectIdentityIndexes(): Promise<IdentityIndexInspection> {
    return this.port.inspectIdentityIndexes();
  }

  private async readCanonicalSourceConfigFence(): Promise<SourceConfigFenceRecord | null> {
    return this.port.readCanonicalSourceConfigFence();
  }

  private assertCanonicalSourceConfigFenceIsValid(
    fence: SourceConfigFenceRecord,
  ): void {
    if (
      fence._id !== QUEST_TASK_V2_CANONICAL_FENCE_ID ||
      fence.fence_key !== QUEST_TASK_V2_CANONICAL_FENCE_ID ||
      typeof fence.revision !== 'number' ||
      !Number.isSafeInteger(fence.revision) ||
      fence.revision < 0
    ) {
      throw new ServiceUnavailableException(
        'Quest task-v2 canonical source/config fence is malformed; source mutations are blocked.',
      );
    }
  }

  private async assertCanonicalSourceConfigFenceReady(): Promise<void> {
    const fence = await this.readCanonicalSourceConfigFence();
    if (!fence) {
      throw new ServiceUnavailableException(
        'Quest task-v2 canonical source/config fence is missing after task-v2 preparation; source mutations are blocked.',
      );
    }
    this.assertCanonicalSourceConfigFenceIsValid(fence);
  }

  async assertEnabledAndReady(): Promise<QuestTaskTransactionCapability> {
    if (!this.enabled) {
      throw new ServiceUnavailableException(
        'Quest task-v2 is disabled by QUEST_TASK_V2_ENABLED.',
      );
    }
    return this.assertReady();
  }
}
