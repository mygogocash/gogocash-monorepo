/**
 * #2867 slice 1: how many stored values on each Mixed id path are strings.
 *
 * Read only. It asks each collection three counts per listed path,
 * `{ <path>: { $type: 'string' } }`, `{ <path>: { $type: 'objectId' } }` and
 * other, each bounded by `maxTimeMS`, plus one estimated document count. Other
 * is a value that is neither a string, an ObjectId nor null. On a scalar path a
 * stored array is other too (`$or` with `$type: 'array'`). On an array path
 * (`array: true` on its row) an element that is neither a string, an ObjectId
 * nor null is other, found with `$elemMatch`, because `$type` matches an array
 * when any one element matches. So is a stored value that is neither an array,
 * a string, an ObjectId nor null, such as the number 42: the second branch of
 * the `$or` takes it, since an array path cannot cast it. An array holding only
 * strings, ObjectIds or nulls is not other, and neither is an empty array
 * (`$size: 0` keeps it out). On a path through an array of sub-documents
 * (`subdocumentArray` on its row), string and ObjectId count the documents in
 * which any sub-document's id has that type, and other also tests each
 * sub-document with `$elemMatch`, so one non-id beside real ids is counted. It
 * never reads a document, so the report carries counts only: no id, name or
 * value. A listed collection the database does not have is reported as not
 * found, never as zero, so a wrong collection name cannot pass as "no strings".
 * A `--collection` that no row lists is refused before any database call.
 */
import mongoose from 'mongoose';
import type { MixedObjectIdPath } from './mixed-object-id-paths';

/** The only database calls this count makes. Nothing here writes. */
export type MixedIdCountDb = {
  listCollections(
    filter: Record<string, never>,
    options: { nameOnly: true },
  ): { toArray(): Promise<Array<{ name: string }>> };
  collection(name: string): {
    estimatedDocumentCount(): Promise<number>;
    countDocuments(
      filter: Record<string, unknown>,
      options: { maxTimeMS: number },
    ): Promise<number>;
  };
};

export type MixedIdPathCount = {
  path: string;
  declaredAt: string;
  string: number | 'timeout';
  objectId: number | 'timeout';
  /** Neither a string, an ObjectId nor null (see the header). */
  other: number | 'timeout';
};

export type MixedIdCollectionCount =
  | { collection: string; found: false }
  | {
      collection: string;
      found: true;
      total: number;
      paths: MixedIdPathCount[];
    };

export type MixedIdCountReport = {
  collections: MixedIdCollectionCount[];
  /** Listed paths with at least one string value. */
  pathsWithStrings: number;
  /** Listed paths with at least one other value. */
  pathsWithOther: number;
  /** Counts that hit `maxTimeMS`; re-run those collections alone. */
  timeouts: number;
  missingCollections: number;
};

export type MixedIdCountOptions = {
  confirmTarget: string | null;
  collection?: string;
  maxTimeMS: number;
};

const DEFAULT_COUNT_MAX_TIME_MS = 60_000;
const MIN_MAX_TIME_MS = 1_000;
const MAX_MAX_TIME_MS = 3_600_000;

function isTimeLimit(error: unknown): boolean {
  const failure = error as { code?: unknown; codeName?: unknown };
  return failure?.code === 50 || failure?.codeName === 'MaxTimeMSExpired';
}

/**
 * The filter for the other values of one path. `$type` matches an array when
 * any one element matches, so an array path tests each element with
 * `$elemMatch`. The second branch takes a stored value that is neither an array,
 * a string, an ObjectId nor null (a number, say); naming `array` in its `$type`
 * list keeps every array out of it, and `$size: 0` keeps an empty array out
 * too, whether or not a server matches `[]` to `$type: 'array'`. A scalar path
 * takes any stored array too. A path through an array of sub-documents keeps
 * the scalar branches, which still read a parent stored as one sub-document,
 * and adds `$elemMatch` on each sub-document: a `$not` on a dotted path through
 * an array holds only when no element matches, so an array with one id and one
 * non-id would count 0 without it.
 */
function otherFilter(row: MixedObjectIdPath): Record<string, unknown> {
  const { path } = row;
  if (row.array === true) {
    return {
      $or: [
        {
          [path]: mongoose.trusted({
            $elemMatch: { $not: { $type: ['string', 'objectId', 'null'] } },
          }),
        },
        {
          [path]: mongoose.trusted({
            $exists: true,
            $not: { $type: ['array', 'string', 'objectId', 'null'] },
          }),
          $nor: [{ [path]: mongoose.trusted({ $size: 0 }) }],
        },
      ],
    };
  }
  const scalar = [
    {
      [path]: mongoose.trusted({
        $exists: true,
        $not: { $type: ['string', 'objectId', 'null'] },
      }),
    },
    { [path]: mongoose.trusted({ $type: 'array' }) },
  ];
  if (!row.subdocumentArray) return { $or: scalar };
  const leaf = path.slice(row.subdocumentArray.length + 1);
  return {
    $or: [
      ...scalar,
      {
        [row.subdocumentArray]: mongoose.trusted({
          $elemMatch: {
            [leaf]: {
              $exists: true,
              $not: { $type: ['string', 'objectId', 'null'] },
            },
          },
        }),
      },
    ],
  };
}

export async function countMixedObjectIdStrings(
  db: MixedIdCountDb,
  rows: readonly MixedObjectIdPath[],
  options: { maxTimeMS: number; collection?: string },
): Promise<MixedIdCountReport> {
  if (
    options.collection &&
    !rows.some((row) => row.collection === options.collection)
  ) {
    throw new Error(
      `--collection=${options.collection} is not a listed collection.`,
    );
  }
  const existing = new Set(
    (await db.listCollections({}, { nameOnly: true }).toArray()).map(
      (entry) => entry.name,
    ),
  );
  const byCollection = new Map<string, MixedObjectIdPath[]>();
  for (const row of rows) {
    if (options.collection && row.collection !== options.collection) continue;
    byCollection.set(row.collection, [
      ...(byCollection.get(row.collection) ?? []),
      row,
    ]);
  }

  const report: MixedIdCountReport = {
    collections: [],
    pathsWithStrings: 0,
    pathsWithOther: 0,
    timeouts: 0,
    missingCollections: 0,
  };
  for (const name of [...byCollection.keys()].sort()) {
    if (!existing.has(name)) {
      report.collections.push({ collection: name, found: false });
      report.missingCollections += 1;
      continue;
    }
    const collection = db.collection(name);
    const total = await collection.estimatedDocumentCount();
    const paths: MixedIdPathCount[] = [];
    for (const row of byCollection.get(name) ?? []) {
      const count = async (
        type: 'string' | 'objectId' | 'other',
      ): Promise<number | 'timeout'> => {
        const filter =
          type === 'other'
            ? otherFilter(row)
            : { [row.path]: mongoose.trusted({ $type: type }) };
        try {
          return await collection.countDocuments(filter, {
            maxTimeMS: options.maxTimeMS,
          });
        } catch (error) {
          if (!isTimeLimit(error)) throw error;
          report.timeouts += 1;
          return 'timeout';
        }
      };
      const strings = await count('string');
      const objectIds = await count('objectId');
      const others = await count('other');
      if (typeof strings === 'number' && strings > 0) {
        report.pathsWithStrings += 1;
      }
      if (typeof others === 'number' && others > 0) {
        report.pathsWithOther += 1;
      }
      paths.push({
        path: row.path,
        declaredAt: row.declaredAt,
        string: strings,
        objectId: objectIds,
        other: others,
      });
    }
    report.collections.push({ collection: name, found: true, total, paths });
  }
  return report;
}

/**
 * Flags: `--confirm-target=<hosts>/<database>` (required by the script),
 * `--collection=<name>` and `--max-time-ms=<1000..3600000>`. Anything else,
 * `--apply` and `--dry-run` included, is refused: this script never writes.
 */
export function parseMixedIdCountArgs(
  argv: readonly string[],
): MixedIdCountOptions {
  const options: MixedIdCountOptions = {
    confirmTarget: null,
    maxTimeMS: DEFAULT_COUNT_MAX_TIME_MS,
  };
  for (const arg of argv) {
    if (arg.startsWith('--confirm-target=')) {
      options.confirmTarget = arg.slice('--confirm-target='.length).trim();
    } else if (arg.startsWith('--collection=')) {
      const name = arg.slice('--collection='.length).trim();
      if (!name) throw new Error('--collection needs a collection name.');
      options.collection = name;
    } else if (arg.startsWith('--max-time-ms=')) {
      const raw = arg.slice('--max-time-ms='.length).trim();
      const value = Number(raw);
      if (
        !/^\d+$/.test(raw) ||
        value < MIN_MAX_TIME_MS ||
        value > MAX_MAX_TIME_MS
      ) {
        throw new Error(
          `--max-time-ms must be a whole number from ${MIN_MAX_TIME_MS} to ${MAX_MAX_TIME_MS}.`,
        );
      }
      options.maxTimeMS = value;
    } else {
      throw new Error(
        `Unknown flag ${arg}. This script never writes, so it takes no --apply or --dry-run.`,
      );
    }
  }
  return options;
}
