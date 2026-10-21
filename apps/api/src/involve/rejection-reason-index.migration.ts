import { isDeepStrictEqual } from 'node:util';

import {
  REJECTION_REASON_NOTE_MAP_COLLECTION,
  REJECTION_REASON_NOTE_MAP_KEY_INDEX,
} from './schemas/rejection-reason-note-map.schema';
import {
  UNMAPPED_REJECTION_NOTE_COLLECTION,
  UNMAPPED_REJECTION_NOTE_KEY_INDEX,
  UNMAPPED_REJECTION_NOTE_OPEN_INDEX,
} from './schemas/unmapped-rejection-note.schema';

/**
 * Controlled rollout of the #3131 rejection-reason indexes.
 *
 * Both schemas set `autoIndex: false`, the repo rule, so their `.index()`
 * declarations are inert on deployed collections. This migration is the only
 * path that creates them: `npm run migrate:rejection-reason-indexes`.
 *
 * - The two unique note-key indexes keep one row per note when the pull and a
 *   postback queue the same note at once. Until they exist a race can write a
 *   second row for a note; the service still closes every row for a note when
 *   the team maps it, so the cost is a duplicate line on the team list.
 * - The open/recent index backs the team list.
 *
 * Either collection may not exist yet; `createIndex` creates it. Additive
 * only: it never drops or rewrites an index. A same-name or same-key index
 * with other options is reported as a conflict for a reviewed repair.
 */
export type RequiredRejectionReasonIndex = {
  collection: string;
  name: string;
  key: Readonly<Record<string, 1 | -1>>;
  unique?: true;
};

export type RejectionReasonIndexInfo = {
  collation?: { locale?: unknown };
  expireAfterSeconds?: unknown;
  hidden?: boolean;
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  sparse?: boolean;
  unique?: boolean;
};

export const REJECTION_REASON_REQUIRED_INDEXES: readonly RequiredRejectionReasonIndex[] =
  [
    {
      collection: UNMAPPED_REJECTION_NOTE_COLLECTION,
      name: UNMAPPED_REJECTION_NOTE_KEY_INDEX,
      key: { note_key: 1 },
      unique: true,
    },
    {
      collection: UNMAPPED_REJECTION_NOTE_COLLECTION,
      name: UNMAPPED_REJECTION_NOTE_OPEN_INDEX,
      key: { open: 1, last_seen_at: -1 },
    },
    {
      collection: REJECTION_REASON_NOTE_MAP_COLLECTION,
      name: REJECTION_REASON_NOTE_MAP_KEY_INDEX,
      key: { note_key: 1 },
      unique: true,
    },
  ];

export function rejectionReasonIndexMatches(
  index: RejectionReasonIndexInfo,
  required: RequiredRejectionReasonIndex,
): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    index.name === required.name &&
    isDeepStrictEqual(index.key, required.key) &&
    (index.unique === true) === (required.unique === true) &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.expireAfterSeconds === undefined &&
    index.partialFilterExpression === undefined &&
    simpleCollation
  );
}

export type RejectionReasonIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: { name: string; unique?: true },
  ): Promise<unknown>;
  indexes(): Promise<RejectionReasonIndexInfo[]>;
};

export type RejectionReasonIndexDatabase = {
  collection(name: string): RejectionReasonIndexCollection;
};

export type RejectionReasonIndexMigrationRow = {
  action: 'conflict' | 'created' | 'missing' | 'ready';
  collection: string;
  name: string;
  ready: boolean;
};

function namespaceMissing(error: unknown): boolean {
  const mongoError = error as { code?: unknown; codeName?: unknown };
  return (
    mongoError?.code === 26 || mongoError?.codeName === 'NamespaceNotFound'
  );
}

async function collectionIndexes(
  collection: Pick<RejectionReasonIndexCollection, 'indexes'>,
): Promise<RejectionReasonIndexInfo[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

/**
 * Dry-run by default: reports `missing` / `conflict` without writing. Apply
 * creates only indexes that are absent and do not collide with another index,
 * then reads them back before calling them ready.
 */
export async function migrateRejectionReasonIndexes(
  database: RejectionReasonIndexDatabase,
  options: { apply: boolean },
): Promise<{ indexes: RejectionReasonIndexMigrationRow[]; ready: boolean }> {
  const reports: RejectionReasonIndexMigrationRow[] = [];
  const row = (
    required: RequiredRejectionReasonIndex,
    action: RejectionReasonIndexMigrationRow['action'],
    ready: boolean,
  ): RejectionReasonIndexMigrationRow => ({
    action,
    collection: required.collection,
    name: required.name,
    ready,
  });

  for (const required of REJECTION_REASON_REQUIRED_INDEXES) {
    const collection = database.collection(required.collection);
    const indexes = await collectionIndexes(collection);
    if (indexes.some((index) => rejectionReasonIndexMatches(index, required))) {
      reports.push(row(required, 'ready', true));
      continue;
    }
    const sameNameOrKey = indexes.some(
      (index) =>
        index.name === required.name ||
        isDeepStrictEqual(index.key, required.key),
    );
    if (sameNameOrKey) {
      reports.push(row(required, 'conflict', false));
      continue;
    }
    if (!options.apply) {
      reports.push(row(required, 'missing', false));
      continue;
    }
    await collection.createIndex(
      { ...required.key },
      {
        name: required.name,
        ...(required.unique ? { unique: true as const } : {}),
      },
    );
    const verified = (await collectionIndexes(collection)).some((index) =>
      rejectionReasonIndexMatches(index, required),
    );
    if (!verified) {
      throw new Error(
        `Index ${required.name} on ${required.collection} could not be verified after creation.`,
      );
    }
    reports.push(row(required, 'created', true));
  }

  return { indexes: reports, ready: reports.every((entry) => entry.ready) };
}
