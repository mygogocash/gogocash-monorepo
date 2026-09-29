/**
 * Owner-run, expand-only rollout of the read indexes the 2026-09 hot-query
 * audit found missing (see docs/mongo-index-baseline.md, "Pending owner
 * apply").
 *
 * WHAT IT DOES. Builds a plan from `listIndexes`, `listCollections` and
 * `estimatedDocumentCount` (metadata only, no document reads). The default dry
 * run stops there. `--apply` then creates each MISSING index, one at a time,
 * and re-reads `listIndexes` to verify it before moving to the next.
 *
 * WHAT IT NEVER DOES. It never drops, hides, or rebuilds an index. The
 * collection contract below exposes no `dropIndex` or `collMod`, so a drop
 * cannot even be expressed without changing the type. It refuses to create
 * anything when any planned index is in `conflict` (its name is taken by a
 * different definition) or `blocked` (the collection has a non-simple default
 * collation the new index would silently inherit). Nothing is created in
 * either case.
 *
 * IDEMPOTENT. `ready` (same name, same definition) and `equivalent` (same
 * definition under another name) are skipped, so a second run is a no-op. An
 * `equivalent` index is NOT renamed: creating the same key under a second name
 * fails with IndexOptionsConflict, and renaming would need a drop.
 *
 * WHY ONE RUNNER FOR SEVERAL OWNERS. Three of these indexes already have their
 * own single-purpose migrations (`migrate:referred-by-index`,
 * `migrate:conversion-user-status-index`, `migrate:money-collection-indexes`).
 * They are included here with the IDENTICAL name and definition, so either
 * route reaches the same end state and each runner reads the other's work as
 * `ready`. This one exists so the owner can close the whole audit in one
 * supervised window.
 */
import { REFERRED_BY_INDEX } from '../user/referred-by-index.migration';
import {
  OFFER_PROVIDER_MERCHANT_ID_INDEX,
  OFFER_PROVIDER_OFFER_ID_INDEX,
} from '../offer/schemas/offer.schema';
import { FAVORITE_OFFER_USER_OFFER_INDEX } from '../offer/schemas/favorite-offer.schema';
import {
  POINT_ACTION_TYPE_CREATED_INDEX,
  POINT_USER_TYPE_INDEX,
} from '../point/schemas/point.schema';

type IndexDeclaration =
  /** Declared on an auto-indexed schema: fresh environments build it on boot. */
  | 'schema'
  /** Declared on an `autoIndex: false` schema: documentation only. */
  | 'schema-inert'
  /** Deliberately not declared; only a migration creates it. */
  | 'migration-only';

export type HotQueryIndexDefinition = {
  collection: string;
  name: string;
  key: Record<string, 1 | -1>;
  partialFilterExpression?: Record<string, unknown>;
  declaration: IndexDeclaration;
  /** The reads this index serves, by symbol. */
  evidence: string;
};

/**
 * Order is the apply order: smallest blast radius and simplest definitions
 * first, the `conversions` builds (largest collection, ~48.9k docs at the
 * 2026-08-16 attestation) last.
 */
export const HOT_QUERY_INDEXES: readonly HotQueryIndexDefinition[] = [
  {
    collection: 'favoriteoffers',
    name: FAVORITE_OFFER_USER_OFFER_INDEX.name,
    key: FAVORITE_OFFER_USER_OFFER_INDEX.key,
    declaration: 'schema',
    evidence:
      'OfferService.favoriteOfferByUser findOne/deleteOne { user_id, offer_id }; getFavoriteOfferByUser find/countDocuments { user_id }',
  },
  {
    collection: 'offers',
    name: OFFER_PROVIDER_OFFER_ID_INDEX.name,
    key: OFFER_PROVIDER_OFFER_ID_INDEX.key,
    declaration: 'schema',
    evidence:
      'ConversionIngestService.resolveMerchantId / hasIssuedMint $or branch { source, provider_offer_id }; hasManualProviderBinding { source, provider_offer_id }',
  },
  {
    collection: 'offers',
    name: OFFER_PROVIDER_MERCHANT_ID_INDEX.name,
    key: OFFER_PROVIDER_MERCHANT_ID_INDEX.key,
    declaration: 'schema',
    evidence:
      'ConversionIngestService.resolveMerchantId / hasIssuedMint $or branch { source, provider_merchant_id }',
  },
  {
    collection: 'users',
    name: REFERRED_BY_INDEX.name,
    key: REFERRED_BY_INDEX.key,
    partialFilterExpression: REFERRED_BY_INDEX.partialFilterExpression,
    declaration: 'migration-only',
    evidence:
      'referrals.service findAll/friendTotals/getInsights, credit-scores.service, PointService invited-friends list: users.referred_by (#2713)',
  },
  {
    collection: 'points',
    name: POINT_USER_TYPE_INDEX.name,
    key: POINT_USER_TYPE_INDEX.key,
    declaration: 'schema',
    evidence:
      "PointService.getPoint $match { user_id, type: 'add' | 'remove' }; per-user quest sums; purchase-credit duplicate check",
  },
  {
    collection: 'points',
    name: POINT_ACTION_TYPE_CREATED_INDEX.name,
    key: POINT_ACTION_TYPE_CREATED_INDEX.key,
    declaration: 'schema',
    evidence:
      "PointService quest leaderboard $match { action: 'referral', type: 'add', createdAt: range }",
  },
  {
    collection: 'conversions',
    name: 'user_id_1_conversion_status_1',
    key: { user_id: 1, conversion_status: 1 },
    declaration: 'schema-inert',
    evidence:
      'checkWithdraw approved-conversion read { user_id, conversion_status }; same contract as migrate:conversion-user-status-index',
  },
  {
    collection: 'conversions',
    name: 'market_1_conversion_status_1',
    key: { market: 1, conversion_status: 1 },
    declaration: 'schema-inert',
    evidence:
      'market-scoped admin ledger $match { market, conversion_status } (#1890); same contract as migrate:money-collection-indexes',
  },
];

const HOT_QUERY_INDEX_BUILD_NOTE = [
  'Build impact: MongoDB (4.2+) index builds take an exclusive collection lock only briefly at the start and end; reads and writes continue during the collection scan.',
  'Each build scans the whole collection and may use up to maxIndexBuildMemoryUsageMegabytes (default 200 MB) before spilling to disk, so this runner builds one index at a time.',
  'On a replica set the build commits only once every data-bearing voting member has finished (default commitQuorum), so a lagging secondary delays completion; watch it with db.currentOp({ "command.createIndexes": { $exists: true } }).',
  'Run in a low-traffic window. A build interrupted by a restart resumes or restarts on its own; rerunning this script is safe.',
].join('\n');

type IndexRow = {
  name?: string;
  key?: Record<string, number>;
  hidden?: boolean;
  sparse?: boolean;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
  collation?: Record<string, unknown>;
  expireAfterSeconds?: number;
};

type HotQueryIndexCollection = {
  indexes(): Promise<IndexRow[]>;
  estimatedDocumentCount(): Promise<number>;
  createIndex(
    key: Record<string, number>,
    options: {
      name: string;
      partialFilterExpression?: Record<string, unknown>;
    },
  ): Promise<string>;
};

export type HotQueryIndexDatabase = {
  collection(name: string): HotQueryIndexCollection;
  listCollections(
    filter: { name: string },
    options: { nameOnly: false },
  ): {
    toArray(): Promise<
      Array<{
        name?: string;
        options?: { collation?: Record<string, unknown> };
      }>
    >;
  };
};

type PlanStatus = 'ready' | 'equivalent' | 'missing' | 'conflict' | 'blocked';

export type HotQueryIndexPlanRow = {
  collection: string;
  name: string;
  key: Record<string, number>;
  partialFilterExpression?: Record<string, unknown>;
  declaration: IndexDeclaration;
  collectionExists: boolean;
  estimatedDocuments: number;
  status: PlanStatus;
  /** Name of the existing index that already serves this definition. */
  existingName?: string;
  evidence: string;
};

type ApplyAction = 'ready' | 'equivalent' | 'created' | 'missing';

type HotQueryIndexReport = {
  applied: boolean;
  ready: boolean;
  indexes: Array<HotQueryIndexPlanRow & { action: ApplyAction | PlanStatus }>;
};

function sameDocument(actual: unknown, expected: unknown): boolean {
  return JSON.stringify(actual ?? null) === JSON.stringify(expected ?? null);
}

/**
 * Same key (field order included), same partial filter, and none of the
 * options that change which documents or queries the index can serve.
 */
function matchesDefinition(
  index: IndexRow,
  definition: HotQueryIndexDefinition,
): boolean {
  const simpleCollation =
    index.collation === undefined || index.collation.locale === 'simple';
  return (
    sameDocument(index.key, definition.key) &&
    sameDocument(
      index.partialFilterExpression,
      definition.partialFilterExpression,
    ) &&
    index.hidden !== true &&
    index.sparse !== true &&
    index.unique !== true &&
    index.expireAfterSeconds === undefined &&
    simpleCollation
  );
}

function isNamespaceNotFound(error: unknown): boolean {
  const mongoError = error as { code?: number; codeName?: string };
  return mongoError.code === 26 || mongoError.codeName === 'NamespaceNotFound';
}

async function collectionIndexes(
  collection: HotQueryIndexCollection,
): Promise<IndexRow[] | null> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (isNamespaceNotFound(error)) return null;
    throw error;
  }
}

async function planRow(
  database: HotQueryIndexDatabase,
  definition: HotQueryIndexDefinition,
): Promise<HotQueryIndexPlanRow> {
  const collection = database.collection(definition.collection);
  const indexes = await collectionIndexes(collection);
  const collectionExists = indexes !== null;
  const rows = indexes ?? [];
  const base = {
    collection: definition.collection,
    name: definition.name,
    key: definition.key,
    ...(definition.partialFilterExpression
      ? { partialFilterExpression: definition.partialFilterExpression }
      : {}),
    declaration: definition.declaration,
    collectionExists,
    estimatedDocuments: collectionExists
      ? await collection.estimatedDocumentCount()
      : 0,
    evidence: definition.evidence,
  };

  const named = rows.find((index) => index.name === definition.name);
  if (named) {
    return matchesDefinition(named, definition)
      ? { ...base, status: 'ready', existingName: definition.name }
      : { ...base, status: 'conflict' };
  }
  const equivalent = rows.find((index) => matchesDefinition(index, definition));
  if (equivalent) {
    return { ...base, status: 'equivalent', existingName: equivalent.name };
  }

  // createIndex without a collation inherits the collection default; a
  // non-simple one would produce a different index than planned.
  if (collectionExists) {
    const [info] = await database
      .listCollections({ name: definition.collection }, { nameOnly: false })
      .toArray();
    const collation = info?.options?.collation;
    if (collation !== undefined && collation.locale !== 'simple') {
      return { ...base, status: 'blocked' };
    }
  }
  return { ...base, status: 'missing' };
}

function formatHotQueryIndexPlanRow(row: HotQueryIndexPlanRow): string {
  const spec = JSON.stringify(row.key);
  const partial = row.partialFilterExpression
    ? ` partial=${JSON.stringify(row.partialFilterExpression)}`
    : '';
  const exists =
    row.status === 'ready'
      ? 'exists: yes'
      : row.status === 'equivalent'
        ? `exists: yes, as ${row.existingName}`
        : row.status === 'conflict'
          ? 'exists: NAME TAKEN by a different definition'
          : row.status === 'blocked'
            ? 'exists: no (collection has a non-simple default collation)'
            : 'exists: no';
  const docs = row.collectionExists
    ? `~${row.estimatedDocuments} docs`
    : 'collection absent (createIndex would create it)';
  return `${row.status.toUpperCase().padEnd(10)} ${row.collection} ${spec}${partial} name=${row.name} | ${exists} | ${docs}`;
}

export async function migrateHotQueryIndexes(
  database: HotQueryIndexDatabase,
  options: {
    apply: boolean;
    log?: (line: string) => void;
    now?: () => number;
  },
): Promise<HotQueryIndexReport> {
  const log = options.log ?? (() => undefined);
  const now = options.now ?? Date.now;

  const plan: HotQueryIndexPlanRow[] = [];
  for (const definition of HOT_QUERY_INDEXES) {
    plan.push(await planRow(database, definition));
  }

  log(
    `Plan (${options.apply ? 'APPLY' : 'dry run, nothing will be created'}):`,
  );
  for (const row of plan) log(`  ${formatHotQueryIndexPlanRow(row)}`);
  log(HOT_QUERY_INDEX_BUILD_NOTE);

  const unsafe = plan.filter(
    (row) => row.status === 'conflict' || row.status === 'blocked',
  );
  if (!options.apply) {
    return {
      applied: false,
      ready: plan.every(
        (row) => row.status === 'ready' || row.status === 'equivalent',
      ),
      indexes: plan.map((row) => ({ ...row, action: row.status })),
    };
  }
  if (unsafe.length > 0) {
    throw new Error(
      `Refusing to apply: ${unsafe
        .map((row) => `${row.collection}.${row.name} is ${row.status}`)
        .join(
          '; ',
        )}. Nothing was created. Resolve these in a reviewed change window; this migration never drops or replaces an index.`,
    );
  }

  const missing = plan.filter((row) => row.status === 'missing');
  if (missing.length === 0) log('Nothing to create: every index is present.');

  const results: HotQueryIndexReport['indexes'] = [];
  let step = 0;
  for (const row of plan) {
    if (row.status !== 'missing') {
      results.push({ ...row, action: row.status as ApplyAction });
      continue;
    }
    step += 1;
    const definition = HOT_QUERY_INDEXES.find(
      (candidate) =>
        candidate.collection === row.collection && candidate.name === row.name,
    )!;
    const collection = database.collection(definition.collection);
    log(
      `[${step}/${missing.length}] creating ${definition.collection}.${definition.name} ${JSON.stringify(definition.key)} (~${row.estimatedDocuments} docs)...`,
    );
    const started = now();

    let createError: unknown;
    try {
      await collection.createIndex(definition.key, {
        name: definition.name,
        ...(definition.partialFilterExpression
          ? { partialFilterExpression: definition.partialFilterExpression }
          : {}),
      });
    } catch (error) {
      // A concurrent identical runner may win the race. Accept it only if the
      // re-read below finds the exact definition; otherwise rethrow.
      createError = error;
    }

    const verified = ((await collectionIndexes(collection)) ?? []).find(
      (index) => matchesDefinition(index, definition),
    );
    if (!verified) {
      log(
        `[${step}/${missing.length}] FAILED ${definition.collection}.${definition.name}; stopping. Indexes created before this step stay in place.`,
      );
      if (createError) throw createError;
      throw new Error(
        `Index ${definition.name} on ${definition.collection} could not be verified after creation.`,
      );
    }
    log(
      `[${step}/${missing.length}] ${createError ? 'already present (concurrent run)' : 'created'} ${definition.collection}.${definition.name} in ${now() - started} ms`,
    );
    results.push({
      ...row,
      existingName: verified.name,
      action: createError ? 'ready' : 'created',
    });
  }

  return { applied: true, ready: true, indexes: results };
}
