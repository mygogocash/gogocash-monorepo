import mongoose from 'mongoose';
import { Db } from 'mongodb';

import {
  CONVERSION_PROVIDER_IDENTITY_INDEX,
  CONVERSION_RAW_ID_INDEX,
  ConversionMigrationCollection,
  ConversionProviderIndexMigrationReport,
  migrateConversionProviderIdentity,
} from './conversion-provider-index.migration';
import {
  QUEST_TASK_V2_CANONICAL_FENCE_ID,
  QUEST_TASK_V2_REQUIRED_INDEXES,
  questTaskIndexMatches,
  RequiredQuestTaskIndex,
} from './quest-task-index.contract';

type IndexInfo = Parameters<typeof questTaskIndexMatches>[0];
type SourceConfigFenceRecord = {
  _id: string;
  fence_key?: unknown;
  revision?: unknown;
  createdAt?: Date;
  updatedAt?: Date;
};
type CanonicalFenceState = 'missing' | 'ready' | 'malformed';

export type QuestTaskIndexMigrationReport = {
  task_v2_indexes_ready: boolean;
  missing_task_v2_indexes: string[];
  created_task_v2_indexes: string[];
  canonical_fence_ready: boolean;
};

export type QuestTaskV2Topology = {
  ready: boolean;
  set_name: string | null;
  logical_session_timeout_minutes: number | null;
};

export type QuestTaskV2UniqueIndexDuplicates = {
  index: string;
  key: Record<string, number>;
  duplicates: Array<{ _id: Record<string, unknown>; count: number }>;
};

export type QuestTaskV2IndexKeyConflict = {
  index: string;
  existing_index: string;
  key: Record<string, number>;
};

/**
 * Read-only readiness computed before the first write; every field describes
 * the database as it was when the run started.
 */
export type QuestTaskV2PreflightReport = {
  topology: QuestTaskV2Topology;
  unique_index_duplicates: QuestTaskV2UniqueIndexDuplicates[];
  index_key_conflicts: QuestTaskV2IndexKeyConflict[];
  index_spec_conflicts: string[];
  blockers: string[];
  ready_to_apply: boolean;
};

export type QuestTaskV2PreparationReport =
  ConversionProviderIndexMigrationReport &
    QuestTaskIndexMigrationReport &
    QuestTaskV2PreflightReport & { migration_complete: boolean };

const DUPLICATE_SAMPLE_LIMIT = 25;

function sameKey(
  actual: Record<string, number> | undefined,
  expected: Record<string, number>,
): boolean {
  return JSON.stringify(actual ?? {}) === JSON.stringify(expected);
}

function indexLabel(collection: string, name: string | undefined): string {
  return `${collection}.${name ?? '(unnamed)'}`;
}

async function indexes(db: Db, collectionName: string): Promise<IndexInfo[]> {
  try {
    return (await db.collection(collectionName).indexes()) as IndexInfo[];
  } catch (error) {
    const mongoError = error as { code?: number; codeName?: string };
    if (mongoError.code === 26 || mongoError.codeName === 'NamespaceNotFound') {
      return [];
    }
    throw error;
  }
}

async function canonicalFenceState(db: Db): Promise<CanonicalFenceState> {
  try {
    const fence = await db
      .collection<SourceConfigFenceRecord>('quest_source_config_fence')
      .findOne({
        $or: [
          { _id: QUEST_TASK_V2_CANONICAL_FENCE_ID },
          { fence_key: QUEST_TASK_V2_CANONICAL_FENCE_ID },
        ],
      });
    if (!fence) return 'missing';
    return fence._id === QUEST_TASK_V2_CANONICAL_FENCE_ID &&
      fence.fence_key === QUEST_TASK_V2_CANONICAL_FENCE_ID &&
      typeof fence.revision === 'number' &&
      Number.isSafeInteger(fence.revision) &&
      fence.revision >= 0
      ? 'ready'
      : 'malformed';
  } catch (error) {
    const mongoError = error as { code?: number; codeName?: string };
    if (mongoError.code === 26 || mongoError.codeName === 'NamespaceNotFound') {
      return 'missing';
    }
    throw error;
  }
}

const MALFORMED_FENCE_MESSAGE =
  'Task-v2 canonical fence is malformed; $setOnInsert cannot repair an existing fence. Repair it explicitly before applying index migrations.';

type IndexConflicts = {
  spec: string | null;
  keys: QuestTaskV2IndexKeyConflict[];
};

/**
 * The conversion migration runs before the task-v2 index step and repairs two
 * conversions states itself: it replaces a same-name provider identity index
 * that fails the contract, and it drops any UNIQUE `{ conversion_id: 1 }`
 * before recreating `conversion_id_1` non-unique.
 */
function repairedByConversionMigration(
  required: RequiredQuestTaskIndex,
  index: IndexInfo,
): boolean {
  if (required.collection !== 'conversions') return false;
  if (required.name === CONVERSION_PROVIDER_IDENTITY_INDEX) {
    return index.name === required.name;
  }
  if (required.name === CONVERSION_RAW_ID_INDEX) {
    return index.unique === true && sameKey(index.key, required.key);
  }
  return false;
}

/**
 * Why createIndex for a missing required index would fail: a same-name index
 * with another spec, or the same key pattern under another name. MongoDB
 * rejects both, and a rejection midway through apply leaves task-v2 indexes
 * without the fence.
 */
function indexConflicts(
  required: RequiredQuestTaskIndex,
  current: IndexInfo[],
  options: { conversionMigrationPending: boolean },
): IndexConflicts {
  if (current.some((index) => questTaskIndexMatches(index, required))) {
    return { spec: null, keys: [] };
  }
  const repaired = (index: IndexInfo) =>
    options.conversionMigrationPending &&
    repairedByConversionMigration(required, index);
  const label = indexLabel(required.collection, required.name);
  const sameName = current.find((index) => index.name === required.name);
  return {
    spec: sameName && !repaired(sameName) ? label : null,
    keys: current
      .filter(
        (index) =>
          index.name !== required.name &&
          sameKey(index.key, required.key) &&
          !repaired(index),
      )
      .map((index) => ({
        index: label,
        existing_index: indexLabel(required.collection, index.name),
        key: required.key,
      })),
  };
}

function specConflictMessage(label: string): string {
  return `Task-v2 index ${label} exists with the wrong key or options; inspect and replace it explicitly before activation.`;
}

function keyConflictMessage(conflict: QuestTaskV2IndexKeyConflict): string {
  return `Index ${conflict.existing_index} has the key of task-v2 index ${conflict.index} under a different name, so creating it would fail; drop or rename it explicitly before activation.`;
}

export async function migrateQuestTaskIndexes(
  db: Db,
  options: { apply: boolean },
): Promise<QuestTaskIndexMigrationReport> {
  const initialFenceState = await canonicalFenceState(db);
  if (options.apply && initialFenceState === 'malformed') {
    throw new Error(MALFORMED_FENCE_MESSAGE);
  }

  if (options.apply) {
    // Refuse every conflict before the first createIndex: a throw midway
    // would leave task-v2 indexes without the fence.
    const refusals: string[] = [];
    const byCollection = new Map<string, IndexInfo[]>();
    for (const required of QUEST_TASK_V2_REQUIRED_INDEXES) {
      if (!byCollection.has(required.collection)) {
        byCollection.set(
          required.collection,
          await indexes(db, required.collection),
        );
      }
      const conflicts = indexConflicts(
        required,
        byCollection.get(required.collection)!,
        { conversionMigrationPending: false },
      );
      if (conflicts.spec) refusals.push(specConflictMessage(conflicts.spec));
      refusals.push(...conflicts.keys.map(keyConflictMessage));
    }
    if (refusals.length > 0) throw new Error(refusals.join(' '));
  }

  const created: string[] = [];
  for (const required of QUEST_TASK_V2_REQUIRED_INDEXES) {
    const current = await indexes(db, required.collection);
    if (current.some((index) => questTaskIndexMatches(index, required))) {
      continue;
    }
    if (!options.apply) continue;
    await db.collection(required.collection).createIndex(required.key, {
      name: required.name,
      ...(required.unique ? { unique: true } : {}),
      ...(required.partialFilterExpression
        ? { partialFilterExpression: required.partialFilterExpression }
        : {}),
    });
    created.push(`${required.collection}.${required.name}`);
  }

  if (options.apply && initialFenceState === 'missing') {
    await db
      .collection<SourceConfigFenceRecord>('quest_source_config_fence')
      .updateOne(
        {
          _id: QUEST_TASK_V2_CANONICAL_FENCE_ID,
          fence_key: QUEST_TASK_V2_CANONICAL_FENCE_ID,
        },
        {
          $setOnInsert: {
            _id: QUEST_TASK_V2_CANONICAL_FENCE_ID,
            fence_key: QUEST_TASK_V2_CANONICAL_FENCE_ID,
            revision: 0,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        },
        { upsert: true },
      );
  }

  const missing: string[] = [];
  for (const required of QUEST_TASK_V2_REQUIRED_INDEXES) {
    const current = await indexes(db, required.collection);
    if (!current.some((index) => questTaskIndexMatches(index, required))) {
      missing.push(`${required.collection}.${required.name}`);
    }
  }
  const fenceReady = (await canonicalFenceState(db)) === 'ready';
  return {
    task_v2_indexes_ready: missing.length === 0 && fenceReady,
    missing_task_v2_indexes: missing,
    created_task_v2_indexes: created,
    canonical_fence_ready: fenceReady,
  };
}

async function inspectTopology(db: Db): Promise<QuestTaskV2Topology> {
  // Read as QuestTaskTransactionService.capability() does, but stricter: this
  // migration only accepts a replica set. Runtime also accepts mongos, which
  // the preparation step has never been rehearsed against.
  const hello: Record<string, unknown> = await db.admin().command({ hello: 1 });
  const setName =
    typeof hello.setName === 'string' && hello.setName ? hello.setName : null;
  const sessionMinutes =
    typeof hello.logicalSessionTimeoutMinutes === 'number'
      ? hello.logicalSessionTimeoutMinutes
      : null;
  return {
    ready: setName !== null && sessionMinutes !== null && sessionMinutes > 0,
    set_name: setName,
    logical_session_timeout_minutes: sessionMinutes,
  };
}

function uniqueKeyDuplicatePipeline(
  required: RequiredQuestTaskIndex,
): Record<string, unknown>[] {
  return [
    // Only documents the partial index will hold can collide in it.
    ...(required.partialFilterExpression
      ? [{ $match: required.partialFilterExpression }]
      : []),
    {
      $group: {
        // A unique index stores a missing field as null, so the two collide.
        _id: Object.fromEntries(
          Object.keys(required.key).map((field) => [
            field.replace(/\./g, '_'),
            { $ifNull: [`$${field}`, null] },
          ]),
        ),
        count: mongoose.trusted({ $sum: 1 }),
      },
    },
    { $match: { count: mongoose.trusted({ $gt: 1 }) } },
    // One past the sample size, so the report can tell "25" from "25+".
    { $limit: DUPLICATE_SAMPLE_LIMIT + 1 },
  ];
}

async function questTaskV2Preflight(
  db: Db,
  conversion: ConversionProviderIndexMigrationReport,
): Promise<QuestTaskV2PreflightReport> {
  const topology = await inspectTopology(db);
  const blockers: string[] = [];
  if (!topology.ready) {
    blockers.push(
      `MongoDB is not a replica set with logical sessions (setName=${topology.set_name ?? 'none'}, logicalSessionTimeoutMinutes=${topology.logical_session_timeout_minutes ?? 'none'}); this preparation migration only accepts a replica set (mongos and standalone are refused here; runtime refuses standalone, so writing the fence there would block every sign-up).`,
    );
  }
  if ((await canonicalFenceState(db)) === 'malformed') {
    blockers.push(MALFORMED_FENCE_MESSAGE);
  }
  if (conversion.duplicate_identities.length > 0) {
    blockers.push(
      `conversions.${CONVERSION_PROVIDER_IDENTITY_INDEX}: ${conversion.duplicate_identities.length}${conversion.duplicate_identities_truncated ? '+' : ''} duplicate canonical provider identities (see duplicate_identities); resolve them before index changes.`,
    );
  }

  // The conversion migration drops ONE unique `{ conversion_id: 1 }` (the
  // repair exemption below assumes that). A second one, e.g. under another
  // collation, would survive and stop the task-v2 index step after the
  // conversions indexes had already changed.
  const rawUniqueIndexes = (await indexes(db, 'conversions')).filter(
    (index) =>
      index.unique === true && sameKey(index.key, { conversion_id: 1 }),
  );
  if (rawUniqueIndexes.length > 1) {
    blockers.push(
      `conversions has ${rawUniqueIndexes.length} unique indexes on { conversion_id: 1 } (${rawUniqueIndexes.map((index) => index.name ?? '?').join(', ')}); the migration repairs only one, so drop the extras explicitly before activation.`,
    );
  }

  const uniqueIndexDuplicates: QuestTaskV2UniqueIndexDuplicates[] = [];
  const keyConflicts: QuestTaskV2IndexKeyConflict[] = [];
  const specConflicts: string[] = [];
  const byCollection = new Map<string, IndexInfo[]>();
  for (const required of QUEST_TASK_V2_REQUIRED_INDEXES) {
    if (!byCollection.has(required.collection)) {
      byCollection.set(
        required.collection,
        await indexes(db, required.collection),
      );
    }
    const current = byCollection.get(required.collection)!;
    if (current.some((index) => questTaskIndexMatches(index, required))) {
      continue;
    }
    const conflicts = indexConflicts(required, current, {
      conversionMigrationPending: true,
    });
    if (conflicts.spec) {
      specConflicts.push(conflicts.spec);
      blockers.push(specConflictMessage(conflicts.spec));
    }
    for (const conflict of conflicts.keys) {
      keyConflicts.push(conflict);
      blockers.push(keyConflictMessage(conflict));
    }

    // The conversion migration checks provider identity itself, on the
    // post-backfill values the index will actually hold.
    if (
      !required.unique ||
      (required.collection === 'conversions' &&
        required.name === CONVERSION_PROVIDER_IDENTITY_INDEX)
    ) {
      continue;
    }
    const sampled = await db
      .collection(required.collection)
      .aggregate<QuestTaskV2UniqueIndexDuplicates['duplicates'][number]>(
        uniqueKeyDuplicatePipeline(required),
        { allowDiskUse: true },
      )
      .toArray();
    const duplicates = sampled.slice(0, DUPLICATE_SAMPLE_LIMIT);
    if (duplicates.length > 0) {
      const label = indexLabel(required.collection, required.name);
      uniqueIndexDuplicates.push({
        index: label,
        key: required.key,
        duplicates,
      });
      blockers.push(
        `${label}: ${duplicates.length}${sampled.length > DUPLICATE_SAMPLE_LIMIT ? '+' : ''} duplicate key groups (see unique_index_duplicates) would fail the unique index build; resolve them before index changes.`,
      );
    }
  }

  return {
    topology,
    unique_index_duplicates: uniqueIndexDuplicates,
    index_key_conflicts: keyConflicts,
    index_spec_conflicts: specConflicts,
    blockers,
    ready_to_apply: blockers.length === 0,
  };
}

/**
 * Task-v2 preparation: conversion provider identity, then every required
 * index, then the canonical fence.
 *
 * From the first task-v2 index until the fence exists, durableJournalRequired
 * rejects every sign-up and conversion ingest, even with the flag off. So the
 * preflight reads every condition that could stop apply partway, and apply
 * refuses before its first write while any of them holds.
 */
export async function migrateQuestTaskV2Preparation(
  db: Db,
  options: { apply: boolean },
): Promise<QuestTaskV2PreparationReport> {
  const conversions = db.collection(
    'conversions',
  ) as unknown as ConversionMigrationCollection;
  const conversionPreview = await migrateConversionProviderIdentity(
    conversions,
    { apply: false },
  );
  const preflight = await questTaskV2Preflight(db, conversionPreview);
  if (options.apply && !preflight.ready_to_apply) {
    throw new Error(
      `Task-v2 index migration refused before any write (${preflight.blockers.length} blocker(s)); run the dry-run for the full report. ${preflight.blockers.join(' ')}`,
    );
  }

  const conversionReport = options.apply
    ? await migrateConversionProviderIdentity(conversions, { apply: true })
    : conversionPreview;
  const taskIndexReport = await migrateQuestTaskIndexes(db, options);
  return {
    ...conversionReport,
    ...taskIndexReport,
    ...preflight,
    migration_complete:
      conversionReport.provider_index_ready &&
      !conversionReport.legacy_unique_index_present &&
      (conversionReport.applied || conversionReport.needs_backfill === 0) &&
      taskIndexReport.task_v2_indexes_ready,
  };
}
