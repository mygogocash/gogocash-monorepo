import {
  ADMIN_POINT_GRANT_COLLECTION,
  ADMIN_POINT_GRANT_INDEXES,
  type AdminPointGrantIndex,
} from './schemas/admin-point-grant.schema';

export type AdminPointGrantIndexInfo = {
  name?: string;
  key?: Record<string, unknown>;
  unique?: boolean;
  partialFilterExpression?: Record<string, unknown>;
};

export type AdminPointGrantIndexCollection = {
  indexes(): Promise<AdminPointGrantIndexInfo[]>;
  createIndex(
    key: Record<string, 1 | -1>,
    options: {
      name: string;
      unique?: true;
      partialFilterExpression?: Record<string, unknown>;
    },
  ): Promise<unknown>;
};

export type AdminPointGrantIndexDatabase = {
  collection(name: string): AdminPointGrantIndexCollection;
};

export type AdminPointGrantIndexRow = {
  name: string;
  /**
   * `missing`: a dry run found it absent. `created`: apply built it.
   * `conflict`: an index with this name or key exists with other options; it
   * is left as it is.
   */
  action: 'ready' | 'missing' | 'created' | 'conflict';
  ready: boolean;
};

export type AdminPointGrantIndexReport = {
  collection: string;
  indexes: AdminPointGrantIndexRow[];
  ready: boolean;
};

function namespaceMissing(error: unknown): boolean {
  const mongoError = error as { code?: unknown; codeName?: unknown };
  return (
    mongoError?.code === 26 || mongoError?.codeName === 'NamespaceNotFound'
  );
}

async function existingIndexes(
  collection: AdminPointGrantIndexCollection,
): Promise<AdminPointGrantIndexInfo[]> {
  try {
    return await collection.indexes();
  } catch (error) {
    if (namespaceMissing(error)) return [];
    throw error;
  }
}

function sameKey(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown>,
): boolean {
  return (
    JSON.stringify(Object.entries(a ?? {})) ===
    JSON.stringify(Object.entries(b))
  );
}

function matches(
  existing: AdminPointGrantIndexInfo,
  wanted: AdminPointGrantIndex,
): boolean {
  return (
    existing.name === wanted.name &&
    sameKey(existing.key, wanted.key) &&
    (existing.unique === true) === (wanted.unique === true) &&
    JSON.stringify(existing.partialFilterExpression ?? null) ===
      JSON.stringify(wanted.partialFilterExpression ?? null)
  );
}

/**
 * Dry run or apply for the five `admin_point_grants` indexes. Dry run reads
 * the index list and writes nothing, not even the collection. Apply builds
 * what is missing, never drops or rewrites an index (a wrong-option index is
 * reported as `conflict` and left for a reviewed repair), and a second apply
 * changes nothing.
 */
export async function migrateAdminPointGrantIndexes(
  database: AdminPointGrantIndexDatabase,
  options: { apply: boolean },
): Promise<AdminPointGrantIndexReport> {
  const collection = database.collection(ADMIN_POINT_GRANT_COLLECTION);
  const existing = await existingIndexes(collection);
  const indexes: AdminPointGrantIndexRow[] = [];
  for (const wanted of ADMIN_POINT_GRANT_INDEXES) {
    if (existing.some((index) => matches(index, wanted))) {
      indexes.push({ name: wanted.name, action: 'ready', ready: true });
      continue;
    }
    const occupied = existing.some(
      (index) => index.name === wanted.name || sameKey(index.key, wanted.key),
    );
    if (occupied) {
      indexes.push({ name: wanted.name, action: 'conflict', ready: false });
      continue;
    }
    if (!options.apply) {
      indexes.push({ name: wanted.name, action: 'missing', ready: false });
      continue;
    }
    await collection.createIndex(
      { ...wanted.key },
      {
        name: wanted.name,
        ...(wanted.unique ? { unique: true as const } : {}),
        ...(wanted.partialFilterExpression
          ? { partialFilterExpression: { ...wanted.partialFilterExpression } }
          : {}),
      },
    );
    indexes.push({ name: wanted.name, action: 'created', ready: true });
  }
  return {
    collection: ADMIN_POINT_GRANT_COLLECTION,
    indexes,
    ready: indexes.every((row) => row.ready),
  };
}

export type AdminPointGrantIndexRun = {
  apply: boolean;
  /** `<hosts>/<database>`, with no credentials, as `--confirm-target` must name it. */
  expectedTarget: string;
};

function argumentValue(
  argv: readonly string[],
  name: string,
): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

/**
 * Reads the script's arguments and target. No flag and `--dry-run` are a dry
 * run. `--apply` needs a MONGO_URI with an explicit database name and
 * `--confirm-target=<hosts>/<database>`, the same guard as the sponsor index
 * script. Never echoes the URI.
 */
export function resolveAdminPointGrantIndexRun(
  argv: readonly string[],
  uri: string | undefined,
): AdminPointGrantIndexRun {
  if (!uri) throw new Error('MONGO_URI is required.');
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  const apply = argv.includes('--apply');
  if (apply && argv.includes('--dry-run')) {
    throw new Error('Pass either --dry-run or --apply, not both.');
  }
  if (apply && !database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
    );
  }
  const expectedTarget = `${hosts}/${database || 'test'}`;
  if (apply && argumentValue(argv, 'confirm-target') !== expectedTarget) {
    throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
  }
  return { apply, expectedTarget };
}
