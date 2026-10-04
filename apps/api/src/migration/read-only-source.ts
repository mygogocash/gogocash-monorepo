import mongoose from 'mongoose';

/**
 * Read-only Mongo facade for the cutover kit (#3011): the post-flip monitors
 * and the per-user parity gather receive this and nothing else.
 *
 * Modelled on `scripts/read-only-audit-cli.ts`. A collection exposes only
 * `find`, `countDocuments` and `aggregate`, so no write method is reachable
 * from the code that uses it. Every read prefers a secondary and carries
 * `maxTimeMS`. Results come back as plain arrays rather than driver cursors,
 * because a cursor exposes its `MongoClient`, and a client can write.
 *
 * `aggregate` refuses, before anything is sent, a pipeline that contains
 * `$out` or `$merge` at any depth: inside `$lookup`, `$facet` and `$unionWith`
 * sub-pipelines as well as at the top level. Those are the only stages that
 * write.
 *
 * `find` takes either a projection (a projected read, like the audit facade)
 * or `raw: true` (whole documents as raw BSON for the parity comparison,
 * which must see exact types: `.lean()` would fold an Int32 into a Double).
 *
 * An optional `session` must be a snapshot session (`snapshot: true`); every
 * read is then sent in it, so they all see one point in time: the driver pins
 * the session to the first read's `atClusterTime` and sends it with each
 * later read. The every-user parity run reads each side this way.
 */
export type ReadOnlyFilter = Readonly<Record<string, unknown>>;

export type ReadOnlyFindOptions = {
  readonly sort?: Readonly<Record<string, 1 | -1>>;
  readonly limit?: number;
};

export type ReadOnlyCollection = {
  find(
    filter: ReadOnlyFilter,
    options: ReadOnlyFindOptions & {
      readonly projection: Readonly<Record<string, 0 | 1>>;
      readonly raw?: never;
    },
  ): Promise<Record<string, unknown>[]>;
  find(
    filter: ReadOnlyFilter,
    options: ReadOnlyFindOptions & {
      readonly raw: true;
      readonly projection?: never;
    },
  ): Promise<Uint8Array[]>;
  countDocuments(filter: ReadOnlyFilter): Promise<number>;
  aggregate(
    pipeline: readonly Record<string, unknown>[],
  ): Promise<Record<string, unknown>[]>;
};

export type ReadOnlySource = {
  collection(name: string): ReadOnlyCollection;
};

export type ReadOnlySourceErrorCode =
  'READ_ONLY_PIPELINE' | 'READ_ONLY_FIND_OPTIONS' | 'READ_ONLY_CONFIG';

export class ReadOnlySourceError extends Error {
  override name = 'ReadOnlySourceError';

  constructor(
    readonly code: ReadOnlySourceErrorCode,
    detail: string,
  ) {
    super(`${code}: ${detail}`);
  }
}

const READ_PREFERENCE = 'secondaryPreferred';

/** The aggregation stages that write. */
const WRITE_STAGES: ReadonlySet<string> = new Set(['$out', '$merge']);

/** Deeper than any real pipeline; past it the check fails closed. */
const MAX_PIPELINE_DEPTH = 64;

export function readOnlySource(
  db: mongoose.mongo.Db,
  options: { maxTimeMS: number; session?: mongoose.mongo.ClientSession },
): ReadOnlySource {
  const maxTimeMS = options?.maxTimeMS;
  if (!Number.isSafeInteger(maxTimeMS) || maxTimeMS <= 0) {
    throw new ReadOnlySourceError(
      'READ_ONLY_CONFIG',
      'maxTimeMS must be a positive integer.',
    );
  }
  const hasSession = options !== null && 'session' in options;
  const session = options?.session;
  if (hasSession && session?.snapshotEnabled !== true) {
    throw new ReadOnlySourceError(
      'READ_ONLY_CONFIG',
      'a session must be a snapshot session.',
    );
  }
  const readOptions = {
    readPreference: READ_PREFERENCE,
    maxTimeMS,
    ...(hasSession ? { session } : {}),
  } as const;

  return Object.freeze({
    collection: (name: string): ReadOnlyCollection => {
      const collection = db.collection(name);
      const find = async (
        filter: ReadOnlyFilter,
        findOptions: ReadOnlyFindOptions & {
          projection?: Readonly<Record<string, 0 | 1>>;
          raw?: true;
        },
      ): Promise<Record<string, unknown>[] | Uint8Array[]> => {
        const { projection, raw, sort, limit } = checkFindOptions(findOptions);
        const driverOptions: Record<string, unknown> = { ...readOptions };
        if (raw) driverOptions.raw = true;
        else driverOptions.projection = projection;
        if (sort) driverOptions.sort = sort;
        if (limit !== undefined) driverOptions.limit = limit;
        const rows = (await collection
          .find(filter as Record<string, unknown>, driverOptions)
          .toArray()) as unknown[];
        // A raw row may be a view into a pooled buffer the driver reuses, so
        // keep a private copy.
        return raw
          ? rows.map((row) => new Uint8Array(row as Uint8Array))
          : (rows as Record<string, unknown>[]);
      };
      return Object.freeze({
        find: find as ReadOnlyCollection['find'],
        countDocuments: (filter: ReadOnlyFilter) =>
          collection.countDocuments(
            filter as Record<string, unknown>,
            readOptions,
          ),
        aggregate: async (pipeline: readonly Record<string, unknown>[]) => {
          assertReadOnlyPipeline(pipeline);
          return (await collection
            .aggregate(pipeline as Record<string, unknown>[], readOptions)
            .toArray()) as Record<string, unknown>[];
        },
      });
    },
  });
}

/**
 * Throws READ_ONLY_PIPELINE when a pipeline is not an array or contains a
 * writing stage anywhere. The walk covers every nested object and array, so a
 * sub-pipeline under any operator, present or future, is checked too.
 */
export function assertReadOnlyPipeline(pipeline: unknown): void {
  if (!Array.isArray(pipeline)) {
    throw new ReadOnlySourceError(
      'READ_ONLY_PIPELINE',
      'the pipeline must be an array of stages.',
    );
  }
  const stage = findWriteStage(pipeline, 0);
  if (stage) {
    throw new ReadOnlySourceError(
      'READ_ONLY_PIPELINE',
      `${stage} writes and is not allowed on a read-only source.`,
    );
  }
}

function findWriteStage(value: unknown, depth: number): string | null {
  if (value === null || typeof value !== 'object') return null;
  if (depth > MAX_PIPELINE_DEPTH) {
    return 'a pipeline nested this deeply';
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findWriteStage(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (isBsonScalar(value)) return null;
  if (typeof (value as { toBSON?: unknown }).toBSON === 'function') {
    // Serialized as whatever toBSON returns, which this walk cannot see.
    return 'a value with toBSON()';
  }
  const entries =
    value instanceof Map ? [...value.entries()] : Object.entries(value);
  for (const [key, child] of entries) {
    if (typeof key === 'string' && WRITE_STAGES.has(key)) return key;
    const found = findWriteStage(child, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Values the driver serializes as a scalar, never as a sub-document. */
function isBsonScalar(value: object): boolean {
  return (
    '_bsontype' in value ||
    value instanceof Date ||
    value instanceof RegExp ||
    ArrayBuffer.isView(value)
  );
}

function checkFindOptions(
  options:
    | (ReadOnlyFindOptions & {
        projection?: Readonly<Record<string, 0 | 1>>;
        raw?: true;
      })
    | undefined,
) {
  const { projection, raw, sort, limit } = options ?? {};
  const isRaw = raw === true;
  if (isRaw === (projection !== undefined)) {
    throw new ReadOnlySourceError(
      'READ_ONLY_FIND_OPTIONS',
      'find takes either a projection or raw: true, not both and not neither.',
    );
  }
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit <= 0)) {
    throw new ReadOnlySourceError(
      'READ_ONLY_FIND_OPTIONS',
      'limit must be a positive integer.',
    );
  }
  return { projection, raw: isRaw, sort, limit };
}
