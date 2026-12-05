import {
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { createHash, randomUUID } from 'node:crypto';
import type { Types } from 'mongoose';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { MEDIA_FOLDER } from 'src/media/media-folders.config';
import {
  CommandOwnedStoredMediaAsset,
  StoredMediaService,
} from 'src/media/stored-media.service';

import {
  QuestMediaCleanupPort,
  type QuestMediaCleanupRow,
} from './quest-media-cleanup.port';

const CLEANUP_LEASE_MS = 60_000;
const DELETE_TIMEOUT_MS = 15_000;
const ABSENCE_PROOF_TIMEOUT_MS = 15_000;
const AMBIGUOUS_PUT_QUIESCENCE_MS = 60_000;
const BATCH_SIZE = 100;

export type QuestMediaCleanupReason =
  'precommit-failure' | 'replaced-after-commit' | 'qa-acceptance';

export type QuestMediaCleanupJournal = {
  cleanupKey: string;
  questId: Types.ObjectId;
  replacementRevision: number;
  reason: QuestMediaCleanupReason;
  assets: CommandOwnedStoredMediaAsset[];
};

type CleanupRow = QuestMediaCleanupRow;

function cleanupPayloadHash(
  input: QuestMediaCleanupJournal,
  asset: CommandOwnedStoredMediaAsset,
) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        cleanup_key: input.cleanupKey,
        quest_id: String(input.questId),
        replacement_revision: input.replacementRevision,
        reason: input.reason,
        asset,
      }),
    )
    .digest('hex');
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

@Injectable()
export class QuestMediaCleanupService implements OnModuleInit {
  private readonly logger = new Logger(QuestMediaCleanupService.name);
  private indexSetup?: Promise<void>;
  private indexSetupError?: unknown;

  constructor(
    private readonly store: QuestMediaCleanupPort,
    private readonly media: StoredMediaService,
  ) {}

  onModuleInit(): void {
    // Cleanup idempotency depends on the exact cleanup-key/object-key unique
    // fence, including in production where automatic index creation is off.
    // Start this eagerly but do not defeat AppModule's lazy Mongo bootstrap;
    // the first journal write awaits the same readiness fence below.
    this.startIndexSetup();
  }

  private startIndexSetup(): void {
    if (this.indexSetup) return;
    this.indexSetupError = undefined;
    this.indexSetup = this.store.ensureIndexes().then(
      () => undefined,
      (error: unknown) => {
        this.indexSetupError = error;
        this.logger.error(
          `Quest media cleanup index setup failed: ${errorMessage(error)}`,
        );
      },
    );
  }

  private async ensureIndexReady(): Promise<void> {
    this.startIndexSetup();
    const attempt = this.indexSetup!;
    await attempt;
    if (this.indexSetupError) {
      if (this.indexSetup === attempt) this.indexSetup = undefined;
      throw new ServiceUnavailableException(
        'Quest media cleanup durability is temporarily unavailable.',
      );
    }
  }

  async journal(input: QuestMediaCleanupJournal): Promise<void> {
    await this.ensureIndexReady();
    for (const asset of input.assets) {
      if (
        asset.provider !== 'r2' ||
        asset.ownership !== 'command-owned' ||
        !asset.owner_key ||
        !asset.owner_attempt_token ||
        !asset.object_key
      ) {
        throw new Error('Refusing to tombstone unverified quest media');
      }
      const payloadHash = cleanupPayloadHash(input, asset);
      await this.store.recordTombstone({
        questId: input.questId,
        cleanupKey: input.cleanupKey,
        payloadHash,
        replacementRevision: input.replacementRevision,
        reason: input.reason,
        asset,
      });
    }
  }

  async hasPending(cleanupKey: string): Promise<boolean> {
    return this.store.hasPendingTombstones(cleanupKey);
  }

  async runForKey(cleanupKey: string): Promise<void> {
    let afterId: Types.ObjectId | undefined;
    do {
      const rows = await this.store.pendingTombstones(
        cleanupKey,
        afterId,
        BATCH_SIZE,
      );
      for (const row of rows) await this.deleteRow(row);
      if (rows.length < BATCH_SIZE) return;
      afterId = rows[rows.length - 1]?._id;
    } while (afterId);
  }

  private async deleteRow(row: CleanupRow): Promise<void> {
    const workerToken = randomUUID();
    const now = new Date();
    const claimed = await this.store.claimTombstone(
      row._id,
      workerToken,
      now,
      new Date(now.getTime() + CLEANUP_LEASE_MS),
    );
    if (!claimed) return;

    if (!(await this.store.ownerCommandHolds(claimed.asset))) {
      await this.release(
        claimed,
        workerToken,
        'Command ownership could not be re-verified',
      );
      return;
    }

    // The adapter builds the filter from the slot registry
    // (questMediaLiveReferenceClauses), never by hand.
    if (await this.store.questStillReferences(claimed.asset.url)) {
      await this.release(
        claimed,
        workerToken,
        'Object is still referenced by a quest',
      );
      return;
    }

    try {
      await this.media.deleteCommandOwnedStrict(
        claimed.asset as CommandOwnedStoredMediaAsset,
        MEDIA_FOLDER.QUESTS,
        DELETE_TIMEOUT_MS,
      );
      if (
        claimed.reason === 'precommit-failure' &&
        !claimed.initial_delete_completed_at
      ) {
        await this.store.markFirstDeleteDone(
          claimed._id,
          workerToken,
          new Date(),
          new Date(Date.now() + AMBIGUOUS_PUT_QUIESCENCE_MS),
        );
        return;
      }
      await this.media.verifyCommandOwnedAbsentStrict(
        claimed.asset as CommandOwnedStoredMediaAsset,
        MEDIA_FOLDER.QUESTS,
        ABSENCE_PROOF_TIMEOUT_MS,
      );
      await this.store.markTombstoneDeleted(
        claimed._id,
        workerToken,
        new Date(),
      );
    } catch (error) {
      await this.release(claimed, workerToken, errorMessage(error));
    }
  }

  private async release(
    row: CleanupRow,
    workerToken: string,
    lastError: string,
  ): Promise<void> {
    await this.store.releaseTombstone(row._id, workerToken, lastError);
  }

  @Cron('30 */10 * * * *')
  async retryPending(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    const rows = await this.store.dueTombstones(BATCH_SIZE);
    for (const row of rows) {
      try {
        await this.deleteRow(row);
      } catch (error) {
        this.logger.error(
          `Quest media cleanup retry failed id=${String(row._id)}: ${errorMessage(error)}`,
        );
      }
    }
  }
}
