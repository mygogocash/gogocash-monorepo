import type { Types } from 'mongoose';

import type { QuestMediaCleanupRow } from './quest-media-cleanup.port';
import type { QuestMediaWriteCommandRow } from './quest-media-write.port';
import type { Quest } from './schemas/quest.schema';

/** One stored quest, as a plain row. */
export type QuestMediaQaQuestRow = Quest & { _id: Types.ObjectId };

/** One stored media write command, as a plain row. */
export type QuestMediaQaCommandRow = QuestMediaWriteCommandRow & {
  _id: Types.ObjectId;
  qa_cleanup_objects_deleted_at?: Date;
};

/**
 * The marker-owned QA quest one committed QA command wrote: its id, QA
 * marker, owning request key and attempt token, and the campaign revision
 * the command committed.
 */
export type QuestMediaQaQuest = {
  questId: Types.ObjectId;
  qaMarker: string;
  requestKey: string;
  attemptToken: string;
  revision: number;
};

/**
 * The committed QA commands of one quest that one QA marker and one clean-up
 * nonce hash own.
 */
export type QuestMediaQaIntents = {
  questId: Types.ObjectId;
  qaMarker: string;
  nonceHash: string;
};

/** One committed QA command, fenced by its request key and attempt token. */
export type QuestMediaQaCommandFence = QuestMediaQaIntents & {
  requestKey: string;
  attemptToken: string;
};

/**
 * The quest media QA status and acceptance clean-up (#6403 Part 12c): the
 * reads of the command, its quest and its clean-up tombstones, the delete of
 * the marker-owned QA quest, and the purge of its tombstones and commands.
 * The MongoDB adapter sends the queries `QuestMediaQaService` sent before
 * the move; the QA guard, the nonce check and every refusal stay in the
 * service. Every method that reaches the store rejects when the store fails;
 * none answers empty, zero, false or null for a failure.
 */
export abstract class QuestMediaQaPort {
  /** The command of `requestKey`, read from the primary, or null. */
  abstract commandByRequestKey(
    requestKey: string,
  ): Promise<QuestMediaQaCommandRow | null>;

  /**
   * The quest `questId` while it still names `requestKey` and `attemptToken`
   * as its media command, read from the primary, or null.
   */
  abstract questOfCommand(
    questId: Types.ObjectId,
    requestKey: string,
    attemptToken: string,
  ): Promise<QuestMediaQaQuestRow | null>;

  /**
   * How many `pending` tombstones the request owns: those whose clean-up key
   * is `requestKey` itself, or starts with `qa-cleanup:<requestKey>:`, the
   * key read literally.
   */
  abstract pendingCleanupOfRequest(requestKey: string): Promise<number>;

  /**
   * The QA acceptance tombstones of `cleanupKey` for quest `questId` at
   * replacement revision `revision`, read from the primary.
   */
  abstract qaTombstones(
    cleanupKey: string,
    questId: Types.ObjectId,
    revision: number,
  ): Promise<QuestMediaCleanupRow[]>;

  /**
   * The `committed` command of `requestKey` for quest `questId` that
   * `qaMarker` owns, read from the primary, or null.
   */
  abstract committedQaCommand(
    requestKey: string,
    questId: Types.ObjectId,
    qaMarker: string,
  ): Promise<QuestMediaQaCommandRow | null>;

  /** The marker-owned QA quest `quest`, read from the primary, or null. */
  abstract qaQuest(
    quest: QuestMediaQaQuest,
  ): Promise<QuestMediaQaQuestRow | null>;

  /**
   * Deletes the marker-owned QA quest `quest`, and only that row. Answers
   * `'stale'` when no quest still meets every part of the identity.
   */
  abstract deleteQaQuest(
    quest: QuestMediaQaQuest,
  ): Promise<'deleted' | 'stale'>;

  /** How many tombstones of `cleanupKey` are `deleted`. */
  abstract deletedTombstoneCount(cleanupKey: string): Promise<number>;

  /**
   * Stamps `qa_cleanup_objects_deleted_at` with `at` on the `committed`
   * command `fence` names. Answers `'lost'` when no command still meets the
   * fence.
   */
  abstract markQaObjectsDeleted(
    fence: QuestMediaQaCommandFence,
    at: Date,
  ): Promise<'marked' | 'lost'>;

  /** How many tombstones of quest `questId` are `pending`. */
  abstract pendingTombstonesOfQuest(questId: Types.ObjectId): Promise<number>;

  /** Deletes every tombstone of quest `questId`; answers how many it deleted. */
  abstract deleteTombstonesOfQuest(questId: Types.ObjectId): Promise<number>;

  /** How many tombstones of quest `questId` are stored, of any status. */
  abstract tombstonesOfQuest(questId: Types.ObjectId): Promise<number>;

  /**
   * Deletes every `committed` command `intents` names; answers how many it
   * deleted.
   */
  abstract deleteQaCommands(intents: QuestMediaQaIntents): Promise<number>;

  /** How many `committed` commands `intents` names. */
  abstract qaCommandCount(intents: QuestMediaQaIntents): Promise<number>;
}
