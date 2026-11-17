import type { Connection } from 'mongoose';

/**
 * Stores for the MongoDB side of the data-access port contracts (#6395
 * Part 3), on a real server. Each is a view over the port's collection, so
 * the adapter under test runs its real queries against it.
 */

/**
 * A view every read of which fails on the server (the pipeline divides by
 * zero) and which refuses every write (a view takes none), for "a database
 * failure throws, never an empty answer".
 */
export async function createFailingView(
  connection: Connection,
  viewOn: string,
  name: string,
): Promise<void> {
  await connection.db!.createCollection(name, {
    viewOn,
    pipeline: [{ $project: { failed: { $divide: [1, 0] } } }],
  });
}

/**
 * A view that takes `msPerRow` of server time for each row it reads (a
 * server-side `sleep`, which `maxTimeMS` interrupts between rows), for "a
 * read with a time limit stops at it".
 *
 * Server-side JavaScript (`$function`) is deprecated since MongoDB 8.0 and
 * fails under `--noscripting`: if the test server drops it, make each row
 * slow some other way (a `$lookup` over a large collection, say), or run
 * mongod with `enableTestCommands` and use the `maxTimeAlwaysTimeOut` fail
 * point.
 */
export async function createSlowView(
  connection: Connection,
  viewOn: string,
  name: string,
  msPerRow: number,
): Promise<void> {
  await connection.db!.createCollection(name, {
    viewOn,
    pipeline: [
      {
        $match: {
          $expr: {
            $function: {
              body: `function () { sleep(${msPerRow}); return true; }`,
              args: [],
              lang: 'js',
            },
          },
        },
      },
    ],
  });
}

/** Every row of a collection as stored, without `_id` and `__v`. */
export async function storedRows(
  connection: Connection,
  collection: string,
): Promise<Array<Record<string, unknown>>> {
  return connection
    .collection(collection)
    .find({}, { projection: { _id: 0, __v: 0 } })
    .toArray();
}

/** MongoDB's MaxTimeMSExpired: a read passed its `maxTimeMS`. */
export function isMaxTimeMSExpired(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 50
  );
}

/**
 * Asserts that a row, or each element of a list of rows, is a plain object
 * (`Object.prototype`, no document methods). Identifiers inside the row may
 * still be `ObjectId` instances.
 */
export function expectPlainRow(value: unknown): void {
  const rows = Array.isArray(value) ? value : [value];
  for (const row of rows) {
    const isObject = row !== null && typeof row === 'object';
    const proto: unknown = isObject ? Object.getPrototypeOf(row) : null;
    if (proto === Object.prototype) continue;
    const prototypeName = !isObject
      ? row === null
        ? 'null'
        : typeof row
      : ((proto as { constructor?: { name?: string } } | null)?.constructor
          ?.name ?? 'null-prototype');
    expect({ isPlain: false, prototype: prototypeName }).toEqual({
      isPlain: true,
      prototype: 'Object',
    });
  }
}

/**
 * A port row is a plain object with exactly these keys. A bson value
 * (anything carrying `_bsontype`, such as ObjectId) must not appear.
 * Dates stay dates. `expectPlainRow` still allows an ObjectId inside a
 * plain object; this does not.
 */
export function expectExactPortRow(
  row: unknown,
  keys: readonly string[],
): void {
  expectPlainRow(row);
  const record = row as Record<string, unknown>;
  expect(Object.keys(record).sort()).toEqual([...keys].sort());
  expect(bsonValuePaths(record)).toEqual([]);
}

function bsonValuePaths(value: unknown, path = '$'): string[] {
  if (value === null || typeof value !== 'object') return [];
  if ('_bsontype' in value) return [path];
  if (value instanceof Date) return [];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      bsonValuePaths(item, `${path}[${index}]`),
    );
  }
  return Object.entries(value).flatMap(([key, item]) =>
    bsonValuePaths(item, `${path}.${key}`),
  );
}
