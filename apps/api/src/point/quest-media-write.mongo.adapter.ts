import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { QuestBannerKey } from './quest-media.validation';
import {
  QuestMediaWritePort,
  type QuestMediaCommit,
  type QuestMediaWriteAttempt,
  type QuestMediaWriteCommandRow,
  type QuestMediaWriteJournalEntry,
} from './quest-media-write.port';
import { Quest } from './schemas/quest.schema';
import {
  QuestMediaWriteCommand,
  type QuestMediaWriteCommandDocument,
} from './schemas/quest-media-write-command.schema';

function attemptFilter(attempt: QuestMediaWriteAttempt) {
  return {
    request_key: attempt.requestKey,
    payload_hash: attempt.payloadHash,
    attempt_token: attempt.attemptToken,
  };
}

/**
 * The commit's filter, in the key order the service sent before the move
 * (#6403 Part 12b-2): the quest, the campaign revision, the config revision
 * and start date of an economic change, the draft fence, then one `$or`, or
 * an `$and` of several, in clause order.
 */
function commitFilter(commit: QuestMediaCommit): Record<string, unknown> {
  const filter: Record<string, unknown> = { _id: commit.questId };
  const orClauses: unknown[][] = [];
  if (commit.expectedRevision === 0) {
    orClauses.push([
      { campaign_revision: 0 },
      { campaign_revision: { $exists: false } },
    ]);
  } else {
    filter.campaign_revision = commit.expectedRevision;
  }
  if (commit.economicChange) {
    if (commit.expectedConfigRevision === 0) {
      orClauses.push([
        { config_revision: 0 },
        { config_revision: { $exists: false } },
      ]);
    } else {
      filter.config_revision = commit.expectedConfigRevision;
    }
  }
  if (commit.economicChange) {
    filter.start_date = { $gt: new Date() };
  }
  if (commit.requireDraftPublication) {
    filter.publication_status = 'draft';
  }
  if (commit.taskV2EconomicChange) {
    orClauses.push([
      { task_v2_state_frozen_at: { $exists: false } },
      { task_v2_state_frozen_at: null },
    ]);
  }
  if (orClauses.length === 1) filter.$or = orClauses[0];
  if (orClauses.length > 1) {
    filter.$and = orClauses.map(($or) => ({ $or }));
  }
  return filter;
}

/** The media fields of a commit, after the admin's patch. */
function commitMediaPatch(commit: QuestMediaCommit): Record<string, unknown> {
  const mediaPatch: Record<string, unknown> = {
    media_command_key: commit.requestKey,
    media_attempt_token: commit.attemptToken,
    campaign_revision: commit.expectedRevision + 1,
    ...(commit.qaMarker ? { qa_marker: commit.qaMarker } : {}),
  };
  for (const { role, asset } of commit.assets) {
    mediaPatch[role] = asset.url;
    mediaPatch[`banner_assets.${role}`] = asset;
  }
  return mediaPatch;
}

/**
 * A saved quest as the port answers it: the document's `toObject()` with the
 * default options (`api/2026-11-22-a-hydrated-edit-read-answers-toobject-without-minimize.md`),
 * or the row of a stand-in that has no `toObject`.
 */
function plainQuest(saved: unknown): Quest {
  const document = saved as { toObject?: () => unknown };
  return (
    typeof document.toObject === 'function' ? document.toObject() : saved
  ) as Quest;
}

/**
 * MongoDB command journal and quest commit for the quest media write
 * (#6403 Parts 12b-1 and 12b-2).
 */
@Injectable()
export class MongoQuestMediaWriteAdapter extends QuestMediaWritePort {
  constructor(
    @InjectModel(QuestMediaWriteCommand.name)
    private readonly commandModel: Model<QuestMediaWriteCommandDocument>,
    @InjectModel(Quest.name)
    private readonly questModel: Model<Quest>,
  ) {
    super();
  }

  ensureIndexes(): Promise<void> {
    return this.commandModel.createIndexes();
  }

  async commandByRequestKey(
    requestKey: string,
  ): Promise<QuestMediaWriteCommandRow | null> {
    return (await this.commandModel
      .findOne({ request_key: requestKey })
      .read('primary')
      .lean()) as QuestMediaWriteCommandRow | null;
  }

  async insertCommand(
    row: QuestMediaWriteJournalEntry,
  ): Promise<'inserted' | 'duplicate'> {
    try {
      await this.commandModel.create(row);
      return 'inserted';
    } catch (error) {
      if ((error as { code?: number } | null)?.code === 11000) {
        return 'duplicate';
      }
      throw error;
    }
  }

  async retryFailedCommand(
    failed: QuestMediaWriteAttempt,
    row: QuestMediaWriteJournalEntry,
  ): Promise<'replaced' | 'lost'> {
    const replaced = await this.commandModel.findOneAndUpdate(
      { ...attemptFilter(failed), status: 'failed' },
      { $set: row },
      { returnDocument: 'after' },
    );
    return replaced ? 'replaced' : 'lost';
  }

  async confirmUpload(
    attempt: QuestMediaWriteAttempt,
    role: QuestBannerKey,
    objectKey: string,
    leaseUntil: Date,
  ): Promise<'confirmed' | 'lost'> {
    const confirmed = await this.commandModel.findOneAndUpdate(
      {
        ...attemptFilter(attempt),
        status: 'uploading',
        planned_assets: {
          $elemMatch: {
            role,
            upload_state: 'planned',
            'asset.object_key': objectKey,
          },
        },
      },
      {
        $set: {
          'planned_assets.$.upload_state': 'confirmed',
          lease_expires_at: leaseUntil,
        },
      },
      { returnDocument: 'after' },
    );
    return confirmed ? 'confirmed' : 'lost';
  }

  async beginCommit(
    attempt: QuestMediaWriteAttempt,
    leaseUntil: Date,
  ): Promise<'committing' | 'lost'> {
    const committing = await this.commandModel.findOneAndUpdate(
      {
        ...attemptFilter(attempt),
        status: 'uploading',
        'planned_assets.upload_state': { $not: { $eq: 'planned' } },
      },
      { $set: { status: 'committing', lease_expires_at: leaseUntil } },
      { returnDocument: 'after' },
    );
    return committing ? 'committing' : 'lost';
  }

  async beginCompensation(
    attempt: QuestMediaWriteAttempt,
    leaseUntil: Date,
    lastError: string,
  ): Promise<void> {
    await this.commandModel.findOneAndUpdate(
      {
        ...attemptFilter(attempt),
        status: { $in: ['uploading', 'committing', 'compensating'] },
      },
      {
        $set: {
          status: 'compensating',
          lease_expires_at: leaseUntil,
          last_error: lastError,
        },
      },
      { returnDocument: 'after' },
    );
  }

  async currentQuest(questId: Types.ObjectId): Promise<Quest | null> {
    return (await this.questModel
      .findById(questId)
      .read('primary')
      .lean()) as Quest | null;
  }

  async commitQuestMedia(
    commit: QuestMediaCommit,
    tx: TransactionToken | null,
  ): Promise<Quest | 'stale'> {
    const session = tx ? mongoSessionOf(tx) : undefined;
    const filter = commitFilter(commit);
    const mediaPatch = commitMediaPatch(commit);
    try {
      const saved = await this.questModel.findOneAndUpdate(
        filter,
        {
          $set: { ...commit.questPatch, ...mediaPatch },
          ...(commit.economicChange ? { $inc: { config_revision: 1 } } : {}),
        },
        {
          returnDocument: 'after',
          upsert: commit.expectedRevision === 0,
          setDefaultsOnInsert: true,
          ...(session ? { session } : {}),
        },
      );
      return saved ? plainQuest(saved) : 'stale';
    } catch (error) {
      if (!isMongoDuplicateKey(error)) throw error;
      // Without a transaction the duplicate (the upsert met a quest that no
      // longer matches) is a stale edit. Inside one, MongoDB has already
      // aborted it: a named answer would let the caller commit, fail as
      // transient and run its callback again for up to 120 s (#6563).
      if (tx) throw duplicateIn(tx, error);
      return 'stale';
    }
  }

  async acceptedQuest(
    command: QuestMediaWriteCommandRow,
  ): Promise<Quest | null> {
    const filter: Record<string, unknown> = {
      _id: command.quest_id,
      media_command_key: command.request_key,
      media_attempt_token: command.attempt_token,
    };
    if (command.committed_revision) {
      filter.campaign_revision = command.committed_revision;
    }
    return (await this.questModel
      .findOne(filter)
      .read('primary')
      .lean()) as Quest | null;
  }

  async markCommitted(
    attempt: QuestMediaWriteAttempt,
    revision: number,
  ): Promise<void> {
    await this.commandModel.findOneAndUpdate(
      attemptFilter(attempt),
      {
        $set: { status: 'committed', committed_revision: revision },
        $unset: { lease_expires_at: 1, last_error: 1 },
      },
      { returnDocument: 'after' },
    );
  }

  async recordReplacementCleanupDone(
    attempt: QuestMediaWriteAttempt,
    at: Date,
  ): Promise<void> {
    await this.commandModel.updateOne(
      { ...attemptFilter(attempt), status: 'committed' },
      { $set: { replacement_cleanup_completed_at: at } },
    );
  }

  async expiredCommands(
    now: Date,
    limit: number,
  ): Promise<QuestMediaWriteCommandRow[]> {
    return (await this.commandModel
      .find({
        status: { $in: ['uploading', 'committing', 'compensating'] },
        $or: [
          { lease_expires_at: { $lte: now } },
          { lease_expires_at: { $exists: false } },
        ],
      })
      .sort({ _id: 1 })
      .limit(limit)
      .read('primary')
      .lean()) as QuestMediaWriteCommandRow[];
  }

  async commandsAwaitingReplacementCleanup(
    limit: number,
  ): Promise<QuestMediaWriteCommandRow[]> {
    return (await this.commandModel
      .find({
        status: 'committed',
        'superseded_assets.0': { $exists: true },
        replacement_cleanup_completed_at: { $exists: false },
      })
      .sort({ _id: 1 })
      .limit(limit)
      .read('primary')
      .lean()) as QuestMediaWriteCommandRow[];
  }

  async markFailed(
    attempt: QuestMediaWriteAttempt,
    lastError: string,
  ): Promise<void> {
    await this.commandModel.findOneAndUpdate(
      { ...attemptFilter(attempt), status: 'compensating' },
      {
        $set: { status: 'failed', last_error: lastError },
        $unset: { lease_expires_at: 1 },
      },
      { returnDocument: 'after' },
    );
  }
}

import { QuestMediaWritePostgresAdapter } from './quest-media-write.postgres.adapter';

export const QUEST_MEDIA_WRITE_PORT_PROVIDER: Provider = {
  provide: QuestMediaWritePort,
  useFactory: (
    pool: Pool | null | undefined,
    commandModel: Model<QuestMediaWriteCommandDocument> | undefined,
    questModel: Model<Quest> | undefined,
  ): QuestMediaWritePort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new QuestMediaWritePostgresAdapter(pool);
    }
    if (!commandModel || !questModel) {
      throw new Error(
        'MongoQuestMediaWriteAdapter requires QuestMediaWriteCommand and Quest models when DATA_STORE is mongo.',
      );
    }
    return new MongoQuestMediaWriteAdapter(commandModel, questModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(QuestMediaWriteCommand.name), optional: true },
    { token: getModelToken(Quest.name), optional: true },
  ],
};
