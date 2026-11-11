import mongoose from 'mongoose';
import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from './gogopass-billing-ledger.contract';
import {
  GOGOPASS_REQUIRED_INDEXES,
  gogopassIndexMatches,
  type GoGoPassIndexInfo,
  type GoGoPassRequiredIndex,
} from './gogopass-index.contract';

export type GoGoPassIndexCollection = {
  aggregate(pipeline: Array<Record<string, unknown>>): {
    toArray(): Promise<unknown[]>;
  };
  createIndex(
    key: Record<string, 1 | -1>,
    options: {
      name: string;
      partialFilterExpression?: Record<string, unknown>;
      unique?: true;
    },
  ): Promise<unknown>;
  countDocuments(filter: Record<string, unknown>): Promise<number>;
  indexes(): Promise<GoGoPassIndexInfo[]>;
  updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount: number }>;
};

export type GoGoPassIndexDatabase = {
  collection(name: string): GoGoPassIndexCollection;
};

export type GoGoPassIndexMigrationRow = {
  action: 'conflict' | 'created' | 'duplicates' | 'missing' | 'ready';
  collection: string;
  duplicateGroups?: number;
  name: string;
  ready: boolean;
};

export type GoGoPassPrivacyMigrationRow = {
  action: 'pending' | 'ready' | 'scrubbed';
  legacyRows: number;
  ready: boolean;
};

function namespaceMissing(error: unknown): boolean {
  const mongoError = error as { code?: unknown; codeName?: unknown };
  return (
    mongoError?.code === 26 || mongoError?.codeName === 'NamespaceNotFound'
  );
}

async function collectionIndexes(
  collection: GoGoPassIndexCollection,
): Promise<GoGoPassIndexInfo[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

async function duplicateGroupCount(
  collection: GoGoPassIndexCollection,
  required: GoGoPassRequiredIndex,
): Promise<number> {
  if (!required.unique) return 0;
  const groupId = Object.fromEntries(
    Object.keys(required.key).map((field) => [field, `$${field}`]),
  );
  const pipeline: Array<Record<string, unknown>> = [
    ...(required.partialFilterExpression
      ? [{ $match: required.partialFilterExpression }]
      : []),
    { $group: { _id: groupId, count: mongoose.trusted({ $sum: 1 }) } },
    { $match: { count: mongoose.trusted({ $gt: 1 }) } },
    { $limit: 25 },
  ];
  try {
    return (await collection.aggregate(pipeline).toArray()).length;
  } catch (error) {
    if (namespaceMissing(error)) return 0;
    throw error;
  }
}

async function legacyWebhookIdentityCount(
  collection: GoGoPassIndexCollection,
): Promise<number> {
  try {
    return await collection.countDocuments({
      app_user_ids: mongoose.trusted({ $exists: true }),
    });
  } catch (error) {
    if (namespaceMissing(error)) return 0;
    throw error;
  }
}

async function ensureGoGoPassIndexes(
  database: GoGoPassIndexDatabase,
  required: readonly GoGoPassRequiredIndex[],
  options: { apply: boolean },
): Promise<GoGoPassIndexMigrationRow[]> {
  const reports: GoGoPassIndexMigrationRow[] = [];
  for (const index of required) {
    const collection = database.collection(index.collection);
    const indexes = await collectionIndexes(collection);
    if (indexes.some((existing) => gogopassIndexMatches(existing, index))) {
      reports.push({
        action: 'ready',
        collection: index.collection,
        name: index.name,
        ready: true,
      });
      continue;
    }
    const sameNameOrKey = indexes.find(
      (existing) =>
        existing.name === index.name ||
        JSON.stringify(existing.key) === JSON.stringify(index.key),
    );
    if (sameNameOrKey) {
      reports.push({
        action: 'conflict',
        collection: index.collection,
        name: index.name,
        ready: false,
      });
      continue;
    }
    const duplicates = await duplicateGroupCount(collection, index);
    if (duplicates > 0) {
      reports.push({
        action: 'duplicates',
        collection: index.collection,
        duplicateGroups: duplicates,
        name: index.name,
        ready: false,
      });
      continue;
    }
    if (!options.apply) {
      reports.push({
        action: 'missing',
        collection: index.collection,
        name: index.name,
        ready: false,
      });
      continue;
    }
    await collection.createIndex(
      { ...index.key },
      {
        name: index.name,
        ...(index.unique ? { unique: true as const } : {}),
        ...(index.partialFilterExpression
          ? {
              partialFilterExpression: {
                ...index.partialFilterExpression,
              },
            }
          : {}),
      },
    );
    reports.push({
      action: 'created',
      collection: index.collection,
      name: index.name,
      ready: true,
    });
  }
  return reports;
}

/**
 * Dry-run/apply migration. It never drops or rewrites an index: wrong-name,
 * wrong-key, or wrong-option collisions require an explicitly reviewed repair.
 */
export async function migrateGoGoPassIndexes(
  database: GoGoPassIndexDatabase,
  options: { apply: boolean },
): Promise<{
  indexes: GoGoPassIndexMigrationRow[];
  privacy: GoGoPassPrivacyMigrationRow;
  ready: boolean;
}> {
  const reports = await ensureGoGoPassIndexes(
    database,
    GOGOPASS_REQUIRED_INDEXES,
    options,
  );
  const webhookInbox = database.collection('revenuecat_webhook_inbox');
  const legacyRows = await legacyWebhookIdentityCount(webhookInbox);
  let privacy: GoGoPassPrivacyMigrationRow;
  if (legacyRows === 0) {
    privacy = { action: 'ready', legacyRows: 0, ready: true };
  } else if (!options.apply) {
    privacy = { action: 'pending', legacyRows, ready: false };
  } else {
    await webhookInbox.updateMany(
      { app_user_ids: mongoose.trusted({ $exists: true }) },
      { $unset: { app_user_ids: '' } },
    );
    const remaining = await legacyWebhookIdentityCount(webhookInbox);
    privacy = {
      action: remaining === 0 ? 'scrubbed' : 'pending',
      legacyRows,
      ready: remaining === 0,
    };
  }
  return {
    indexes: reports,
    privacy,
    ready: reports.every((row) => row.ready) && privacy.ready,
  };
}

/**
 * #4069: audits and creates the billing ledger's own indexes. Dry run by
 * default; it never drops or rewrites an index. The ledger writes nothing
 * until every one is ready.
 */
export async function migrateGoGoPassBillingLedgerIndexes(
  database: GoGoPassIndexDatabase,
  options: { apply: boolean },
): Promise<{ indexes: GoGoPassIndexMigrationRow[]; ready: boolean }> {
  const indexes = await ensureGoGoPassIndexes(
    database,
    GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES,
    options,
  );
  return { indexes, ready: indexes.every((row) => row.ready) };
}
