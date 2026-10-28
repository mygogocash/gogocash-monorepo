/**
 * Controlled index creation for the two money collections, `withdraws` and
 * `conversions` (#1919 review).
 *
 * Both had the wrong answer, in opposite directions:
 *
 *   - `withdraws` auto-indexed. Every deployment asked Mongo to build whatever
 *     the schema declared, unscheduled, over live payout data — including six
 *     UNIQUE partial indexes whose duplicates no one had audited, and a
 *     compound `{ market, status, createdAt }` added in the same release that
 *     introduced the market field. `withdrawMethod.schema.ts` had already
 *     turned `autoIndex` off for exactly this reason; `withdraw.schema.ts`
 *     simply had not.
 *   - `conversions` has `autoIndex: false`, so its `{ market, conversion_status }`
 *     declaration was inert and no migration created it: an index that could
 *     never exist.
 *
 * The consistent answer, and the one the rest of this repo already uses
 * (`user_identities`, `deeplinks`, `withdrawmethods`, quest collections):
 * declarations describe intent, a reviewed migration creates.
 *
 * `conversions` also owns `uniq_referral_bonus_payout` (#3484): a
 * database-level guard against a double referral bonus payout. Production
 * lacked it on 28 Oct 2026. A build over existing duplicates fails and
 * creates no such index.
 *
 * ADDITIVE-ONLY. The collection contract below deliberately exposes no
 * `dropIndex`: a live index that shares a name but not a definition is a
 * production decision this migration is not authorised to reverse, because
 * dropping a UNIQUE index on the money collection to rebuild it opens a window
 * in which duplicate payouts are insertable.
 *
 * The default DRY RUN is the readiness check: it reports, per index,
 * `ready | missing | conflict` and never touches the collection.
 *
 *   npm run migrate:money-collection-indexes
 *   npm run migrate:money-collection-indexes -- \
 *     --apply --confirm-audit-reviewed --confirm-target=<hosts>/<database>
 */
import {
  ConversionSchema,
  REFERRAL_BONUS_PAYOUT_INDEX_NAME,
} from './conversion.schema';
import { WithdrawSchema } from './withdraw.schema';

/**
 * The market index: one of the two conversions indexes this migration owns,
 * with `REFERRAL_BONUS_PAYOUT_INDEX_NAME` (#3484).
 *
 * NOT the whole schema: `user_id_1_conversion_status_1` has its own audited
 * rollout (`migrate:conversion-user-status-index`), and the unique
 * provider-identity / quest-payout / reward-idempotency indexes need duplicate
 * audits that belong to their own reviewed windows. Widening this to every
 * declaration would smuggle those builds into an unrelated migration.
 */
const CONVERSION_MARKET_INDEX_NAME = 'market_1_conversion_status_1';

type IndexRow = {
  name?: string;
  key?: Record<string, number>;
  unique?: boolean;
  sparse?: boolean;
  hidden?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  expireAfterSeconds?: number;
  collation?: Record<string, unknown>;
};

type CreateIndexOptions = {
  name: string;
  unique?: true;
  sparse?: true;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

type MoneyCollectionIndexCollection = {
  indexes(): Promise<IndexRow[]>;
  createIndex(
    key: Record<string, number>,
    options: CreateIndexOptions,
  ): Promise<string>;
};

export type MoneyCollectionIndexDatabase = {
  collection(name: string): MoneyCollectionIndexCollection;
};

type MoneyCollectionIndexAction = 'ready' | 'missing' | 'created' | 'conflict';

type MoneyCollectionIndexReport = {
  applied: boolean;
  ready: boolean;
  indexes: Array<{
    collection: string;
    name: string;
    action: MoneyCollectionIndexAction;
  }>;
};

type DeclaredIndex = {
  key: Record<string, number>;
  options: CreateIndexOptions;
};

type SchemaWithIndexes = {
  indexes(): unknown[];
};

/** `{ market: 1, status: 1, createdAt: -1 }` -> `market_1_status_1_createdAt_-1`. */
function defaultIndexName(key: Record<string, number>): string {
  return Object.entries(key)
    .map(([field, direction]) => `${field}_${direction}`)
    .join('_');
}

/**
 * The schema declarations, normalised into exactly the `createIndex` call each
 * one implies. Reading them off the schema keeps ONE source of truth: an index
 * added to `withdraw.schema.ts` is covered here the moment it is declared,
 * which is what makes turning `autoIndex` off safe.
 */
function declaredIndexes(schema: SchemaWithIndexes): DeclaredIndex[] {
  const declarations = schema.indexes() as Array<
    [Record<string, number>, Record<string, unknown> | undefined]
  >;

  return declarations.map(([key, declared]) => {
    const source = declared ?? {};
    const options: CreateIndexOptions = {
      name:
        typeof source.name === 'string' ? source.name : defaultIndexName(key),
    };
    if (source.unique === true) options.unique = true;
    if (source.sparse === true) options.sparse = true;
    if (source.partialFilterExpression) {
      options.partialFilterExpression =
        source.partialFilterExpression as Record<string, unknown>;
    }
    if (source.collation) {
      options.collation = source.collation as Record<string, unknown>;
    }
    if (typeof source.expireAfterSeconds === 'number') {
      options.expireAfterSeconds = source.expireAfterSeconds;
    }
    return { key, options };
  });
}

const MIGRATION_TARGETS: Array<{
  collection: string;
  indexes: DeclaredIndex[];
}> = [
  { collection: 'withdraws', indexes: declaredIndexes(WithdrawSchema) },
  {
    collection: 'conversions',
    indexes: declaredIndexes(ConversionSchema).filter(
      (index) =>
        index.options.name === CONVERSION_MARKET_INDEX_NAME ||
        index.options.name === REFERRAL_BONUS_PAYOUT_INDEX_NAME,
    ),
  },
];

function sameDocument(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual ?? null) === JSON.stringify(expected ?? null);
}

/**
 * Mongo echoes a FULL collation document (`caseLevel`, `version`, and the
 * rest), not the two keys the schema asked for. A byte-compare would report a
 * conflict on an index that is already exactly right and block the migration
 * behind a manual window it does not need.
 */
function sameCollation(
  live: Record<string, unknown> | undefined,
  declared: Record<string, unknown> | undefined,
): boolean {
  if (!declared) return live === undefined;
  if (!live) return false;
  if (live.locale !== declared.locale) return false;
  return declared.strength === undefined || live.strength === declared.strength;
}

/**
 * A live index counts only if every semantic that changes correctness or
 * planner eligibility is identical. Uniqueness, the partial filter, sparseness
 * and collation are all load-bearing on this collection — a weaker index under
 * the right name is a missing guard, not a substitute.
 */
function matchesDeclaration(live: IndexRow, declared: DeclaredIndex): boolean {
  return (
    sameDocument(live.key, declared.key) &&
    (live.unique === true) === (declared.options.unique === true) &&
    (live.sparse === true) === (declared.options.sparse === true) &&
    live.hidden !== true &&
    sameDocument(
      live.partialFilterExpression,
      declared.options.partialFilterExpression,
    ) &&
    live.expireAfterSeconds === declared.options.expireAfterSeconds &&
    sameCollation(live.collation, declared.options.collation)
  );
}

async function collectionIndexes(
  collection: MoneyCollectionIndexCollection,
): Promise<IndexRow[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    const mongoError = error as { code?: number; codeName?: string };
    if (mongoError.code === 26 || mongoError.codeName === 'NamespaceNotFound') {
      return [];
    }
    throw error;
  }
}

type AuditedIndex = {
  collection: string;
  declared: DeclaredIndex;
  action: 'ready' | 'missing' | 'conflict';
};

async function audit(
  database: MoneyCollectionIndexDatabase,
): Promise<AuditedIndex[]> {
  const audited: AuditedIndex[] = [];
  for (const target of MIGRATION_TARGETS) {
    const live = await collectionIndexes(
      database.collection(target.collection),
    );
    for (const declared of target.indexes) {
      const named = live.find((row) => row.name === declared.options.name);
      audited.push({
        collection: target.collection,
        declared,
        action:
          named === undefined
            ? 'missing'
            : matchesDeclaration(named, declared)
              ? 'ready'
              : 'conflict',
      });
    }
  }
  return audited;
}

export async function migrateMoneyCollectionIndexes(
  database: MoneyCollectionIndexDatabase,
  options: { apply: boolean },
): Promise<MoneyCollectionIndexReport> {
  const audited = await audit(database);

  if (!options.apply) {
    return {
      applied: false,
      ready: audited.every((entry) => entry.action === 'ready'),
      indexes: audited.map((entry) => ({
        collection: entry.collection,
        name: entry.declared.options.name,
        action: entry.action,
      })),
    };
  }

  // Refuse before mutating anything: a half-applied run against a collection
  // that already disagrees with the schema is harder to reason about than a
  // clean refusal.
  const conflicts = audited.filter((entry) => entry.action === 'conflict');
  if (conflicts.length > 0) {
    const names = conflicts
      .map((entry) => `${entry.collection}.${entry.declared.options.name}`)
      .join(', ');
    throw new Error(
      `Refusing to apply: ${names} already exist with a different definition. Nothing was created. This migration never drops an index — resolve the difference in a reviewed production window.`,
    );
  }

  const pending = audited.filter((entry) => entry.action === 'missing');
  let createError: unknown;
  for (const entry of pending) {
    try {
      await database
        .collection(entry.collection)
        .createIndex(entry.declared.key, entry.declared.options);
    } catch (error) {
      // An identical concurrent apply may have won the race. Only the
      // post-create readback below decides; every other error resurfaces.
      createError ??= error;
    }
  }

  const verified = await audit(database);
  const unverified = verified.filter((entry) => entry.action !== 'ready');
  if (unverified.length > 0) {
    if (createError) throw createError;
    const names = unverified
      .map((entry) => `${entry.collection}.${entry.declared.options.name}`)
      .join(', ');
    throw new Error(`Index creation could not be verified for ${names}.`);
  }

  const createdNames = new Set(
    pending.map(
      (entry) => `${entry.collection}.${entry.declared.options.name}`,
    ),
  );
  return {
    applied: true,
    ready: true,
    indexes: verified.map((entry) => ({
      collection: entry.collection,
      name: entry.declared.options.name,
      action: createdNames.has(
        `${entry.collection}.${entry.declared.options.name}`,
      )
        ? 'created'
        : 'ready',
    })),
  };
}
