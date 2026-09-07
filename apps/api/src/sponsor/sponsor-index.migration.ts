import {
  SPONSOR_REQUIRED_INDEXES,
  sponsorIndexMatches,
  type RequiredSponsorIndex,
  type SponsorIndexInfo,
} from './sponsor-index.contract';

export type SponsorIndexCollection = {
  createIndex(
    key: Record<string, 1 | -1>,
    options: {
      name: string;
      partialFilterExpression?: Record<string, unknown>;
      unique?: true;
    },
  ): Promise<unknown>;
  indexes(): Promise<SponsorIndexInfo[]>;
};

export type SponsorIndexDatabase = {
  collection(name: string): SponsorIndexCollection;
};

export type SponsorIndexMigrationRow = {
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
  collection: SponsorIndexCollection,
): Promise<SponsorIndexInfo[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

/**
 * Idempotent sponsor-index rollout (#2464). Dry-run reports missing/conflict
 * without writing. Apply creates only indexes that are absent and compatible.
 * Never drops or rewrites a conflicting index — repair explicitly.
 */
export async function migrateSponsorIndexes(
  database: SponsorIndexDatabase,
  options: { apply: boolean },
): Promise<{ indexes: SponsorIndexMigrationRow[]; ready: boolean }> {
  const reports: SponsorIndexMigrationRow[] = [];

  for (const required of SPONSOR_REQUIRED_INDEXES) {
    const collection = database.collection(required.collection);
    const indexes = await collectionIndexes(collection);
    if (indexes.some((index) => sponsorIndexMatches(index, required))) {
      reports.push({
        action: 'ready',
        collection: required.collection,
        name: required.name,
        ready: true,
      });
      continue;
    }

    const sameNameOrKey = indexes.find(
      (index) =>
        index.name === required.name ||
        JSON.stringify(index.key) === JSON.stringify(required.key),
    );
    if (sameNameOrKey) {
      reports.push({
        action: 'conflict',
        collection: required.collection,
        name: required.name,
        ready: false,
      });
      continue;
    }

    if (!options.apply) {
      reports.push({
        action: 'missing',
        collection: required.collection,
        name: required.name,
        ready: false,
      });
      continue;
    }

    await createRequiredIndex(collection, required);
    reports.push({
      action: 'created',
      collection: required.collection,
      name: required.name,
      ready: true,
    });
  }

  return {
    indexes: reports,
    ready: reports.every((row) => row.ready),
  };
}

async function createRequiredIndex(
  collection: SponsorIndexCollection,
  required: RequiredSponsorIndex,
): Promise<void> {
  await collection.createIndex(
    { ...required.key },
    {
      name: required.name,
      ...(required.unique ? { unique: true as const } : {}),
      ...(required.partialFilterExpression
        ? {
            partialFilterExpression: {
              ...required.partialFilterExpression,
            },
          }
        : {}),
    },
  );
}
