import { isDeepStrictEqual } from 'node:util';

import {
  PROGRAMME_RULES_COLLECTION,
  PROGRAMME_RULES_SEQUENCE_INDEX,
} from './schemas/programme-rules-record.schema';

/**
 * Controlled rollout of the `programme_rules` index (#3130 slice D).
 *
 * The schema sets `autoIndex: false`, the repo rule, so this migration is the
 * only path that creates it: `npm run migrate:programme-rules-indexes`.
 *
 * The unique `(source, programme_id, kind, sequence)` index makes two
 * concurrent appends of the same change collide, so a programme never gets
 * two records with one sequence number. Until it exists the records still
 * append and read correctly (the latest is read by sequence, then time); a
 * race could only leave a duplicate sequence, which the alert ledger already
 * sends once. Reads by programme also use it.
 *
 * Additive only: it never drops or rewrites an index. A same-name or same-key
 * index with other options is reported as a conflict for a reviewed repair.
 * The collection may not exist yet; `createIndex` creates it.
 */
export type RequiredProgrammeRulesIndex = {
  name: string;
  key: Readonly<Record<string, 1 | -1>>;
  unique: true;
};

export type ProgrammeRulesIndexInfo = {
  collation?: { locale?: unknown };
  expireAfterSeconds?: unknown;
  hidden?: boolean;
  key?: Record<string, unknown>;
  name?: string;
  partialFilterExpression?: Record<string, unknown>;
  sparse?: boolean;
  unique?: boolean;
};

export const PROGRAMME_RULES_REQUIRED_INDEXES: readonly RequiredProgrammeRulesIndex[] =
  [
    {
      name: PROGRAMME_RULES_SEQUENCE_INDEX,
      key: { source: 1, programme_id: 1, kind: 1, sequence: -1 },
      unique: true,
    },
  ];

function programmeRulesIndexMatches(
  index: ProgrammeRulesIndexInfo,
  required: RequiredProgrammeRulesIndex,
): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation?.locale === 'simple';
  return (
    index.name === required.name &&
    isDeepStrictEqual(index.key, required.key) &&
    index.unique === true &&
    index.sparse !== true &&
    index.hidden !== true &&
    index.expireAfterSeconds === undefined &&
    index.partialFilterExpression === undefined &&
    simpleCollation
  );
}

export type ProgrammeRulesIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: { name: string; unique: true },
  ): Promise<unknown>;
  indexes(): Promise<ProgrammeRulesIndexInfo[]>;
};

export type ProgrammeRulesIndexDatabase = {
  collection(name: string): ProgrammeRulesIndexCollection;
};

export type ProgrammeRulesIndexMigrationRow = {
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
  collection: Pick<ProgrammeRulesIndexCollection, 'indexes'>,
): Promise<ProgrammeRulesIndexInfo[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

/**
 * Dry-run by default: reports `missing` / `conflict` without writing. Apply
 * creates only an index that is absent and does not collide with another,
 * then reads it back before calling it ready.
 */
export async function migrateProgrammeRulesIndexes(
  database: ProgrammeRulesIndexDatabase,
  options: { apply: boolean },
): Promise<{ indexes: ProgrammeRulesIndexMigrationRow[]; ready: boolean }> {
  const collection = database.collection(PROGRAMME_RULES_COLLECTION);
  const reports: ProgrammeRulesIndexMigrationRow[] = [];
  const row = (
    required: RequiredProgrammeRulesIndex,
    action: ProgrammeRulesIndexMigrationRow['action'],
    ready: boolean,
  ): ProgrammeRulesIndexMigrationRow => ({
    action,
    collection: PROGRAMME_RULES_COLLECTION,
    name: required.name,
    ready,
  });

  for (const required of PROGRAMME_RULES_REQUIRED_INDEXES) {
    const indexes = await collectionIndexes(collection);
    if (indexes.some((index) => programmeRulesIndexMatches(index, required))) {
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
      { name: required.name, unique: true },
    );
    const verified = (await collectionIndexes(collection)).some((index) =>
      programmeRulesIndexMatches(index, required),
    );
    if (!verified) {
      throw new Error(
        `Index ${required.name} on ${PROGRAMME_RULES_COLLECTION} could not be verified after creation.`,
      );
    }
    reports.push(row(required, 'created', true));
  }

  return { indexes: reports, ready: reports.every((entry) => entry.ready) };
}
