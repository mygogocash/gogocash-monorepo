/**
 * Shared plumbing for the read-only operator audits behind the "solve: human"
 * tickets (#2874, #2877, #2844, #3118).
 *
 * Each audit gets ONLY a facade exposing projected `find` / `countDocuments`
 * reads. Writes are not reachable from the audit code, any write-looking flag
 * is refused before a connection is opened, reads prefer a secondary, and a
 * failed query is reported by error name/code only, with the URI and its
 * credentials redacted. Nothing here prints a secret or a file's contents.
 */

import mongoose from 'mongoose';

export type ReadOnlyCursor = AsyncIterable<Record<string, unknown>> & {
  toArray: () => Promise<Record<string, unknown>[]>;
};

export type ReadOnlyCollection = {
  find: (
    filter: Record<string, unknown>,
    projection: Record<string, 1 | 0>,
    options?: { sort?: Record<string, 1 | -1>; limit?: number },
  ) => ReadOnlyCursor;
  countDocuments: (filter: Record<string, unknown>) => Promise<number>;
};

/** The only surface an audit receives. */
export type ReadOnlyAuditDb = {
  collection: (name: string) => ReadOnlyCollection;
};

export function readOnlyAuditDb(
  db: mongoose.mongo.Db,
  maxTimeMS: number,
): ReadOnlyAuditDb {
  return {
    collection: (name) => {
      const collection = db.collection(name);
      return {
        find: (filter, projection, options = {}) => {
          let cursor = collection.find(filter, { projection, maxTimeMS });
          if (options.sort) cursor = cursor.sort(options.sort);
          if (options.limit) cursor = cursor.limit(options.limit);
          return cursor as unknown as ReadOnlyCursor;
        },
        countDocuments: (filter) =>
          collection.countDocuments(filter, { maxTimeMS }),
      };
    },
  };
}

// A cell that starts with one of these opens as a formula in a spreadsheet.
// Names come from partner feeds, so a leading quote keeps the cell as text.
const CSV_FORMULA_TRIGGER = /^[=+\-@\t\r]/;

/** A text cell as a spreadsheet must read it: a formula trigger gets a leading quote. */
export function neutraliseCsvFormula(cell: string): string {
  return CSV_FORMULA_TRIGGER.test(cell) ? `'${cell}` : cell;
}

export class ReadOnlyAuditUsageError extends Error {
  override name = 'ReadOnlyAuditUsageError';
}

const WRITE_FLAG =
  /^--(apply|write|fix|execute|commit|migrate|repair|confirm|backfill|pay|payout|update|delete|flip|set)\b/;

/**
 * Parse `--json`, `--dry-run` (accepted, a no-op: a dry run is the only run),
 * `--help`, and the audit's own `--name=value` and boolean options. Any
 * write-looking or unknown flag is refused.
 */
export function parseReadOnlyAuditArgs(
  argv: readonly string[],
  valueOptions: readonly string[] = [],
  booleanOptions: readonly string[] = [],
): {
  json: boolean;
  help: boolean;
  values: Record<string, string[]>;
  flags: Set<string>;
} {
  const out = {
    json: false,
    help: false,
    values: {} as Record<string, string[]>,
    flags: new Set<string>(),
  };
  for (const arg of argv) {
    if (arg === '--json') out.json = true;
    else if (arg === '--dry-run') continue;
    else if (arg === '--help' || arg === '-h') out.help = true;
    else if (WRITE_FLAG.test(arg)) {
      throw new ReadOnlyAuditUsageError(
        `Refusing ${arg}: this audit is read-only and has no apply mode.`,
      );
    } else if (booleanOptions.includes(arg.replace(/^--/, ''))) {
      out.flags.add(arg.replace(/^--/, ''));
    } else {
      const match = /^--([a-z][a-z-]*)=(.+)$/.exec(arg);
      if (match && valueOptions.includes(match[1])) {
        (out.values[match[1]] ??= []).push(match[2]);
      } else {
        throw new ReadOnlyAuditUsageError(`Unknown argument: ${arg}`);
      }
    }
  }
  return out;
}

/** Minor units (an integer) -> a 2 dp decimal string, exact (no float formatting). */
export function formatMinor(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** Last 6 characters of an id: enough to look a row up, not to identify it. */
export function maskAuditId(id: unknown): string {
  const raw = String(id ?? '');
  return raw.length <= 6 ? raw : `...${raw.slice(-6)}`;
}

const HOST_PATTERN =
  /^(?:[a-z0-9_%-]+(?:\.[a-z0-9_%-]+)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/;

/**
 * Hosts and database name of a Mongo URI, never the credentials. Returns null
 * rather than guessing when the URI cannot be split safely: an unescaped '/'
 * or '?' in the password would otherwise leave part of it as the "host".
 */
export function describeMongoTarget(
  uri: string,
): { hosts: string[]; database: string | null } | null {
  const match = /^mongodb(?:\+srv)?:\/\/([\s\S]*)$/i.exec(uri.trim());
  if (!match) return null;
  const rest = match[1];
  const authorityEnd = rest.search(/[/?]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const tail = authorityEnd === -1 ? '' : rest.slice(authorityEnd);
  if (tail.includes('@')) return null;
  const hostList = authority.slice(authority.lastIndexOf('@') + 1);
  const hosts = hostList.split(',').map((host) => host.trim().toLowerCase());
  if (hosts.some((host) => !HOST_PATTERN.test(host))) return null;
  const rawDatabase = tail.startsWith('/') ? tail.slice(1).split('?')[0] : '';
  if (!rawDatabase) return { hosts, database: null };
  try {
    return { hosts, database: decodeURIComponent(rawDatabase) };
  } catch {
    return null;
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Strip a Mongo URI and its credentials (raw and decoded) from free text. */
export function redactSecrets(text: string, uri: string): string {
  let out = text;
  const secrets = new Set<string>();
  if (uri) secrets.add(uri);
  const userinfo = /^mongodb(?:\+srv)?:\/\/([^@]*)@/i.exec(uri ?? '')?.[1];
  if (userinfo) {
    for (const part of [userinfo, ...userinfo.split(':')]) {
      secrets.add(part);
      try {
        secrets.add(decodeURIComponent(part));
      } catch {
        // keep the raw form only
      }
    }
  }
  [...secrets]
    .filter((secret) => secret.length >= 3)
    .sort((a, b) => b.length - a.length)
    .forEach((secret) => {
      out = out.replace(new RegExp(escapeRegExp(secret), 'g'), '<redacted>');
    });
  return out.replace(/(mongodb(?:\+srv)?:\/\/)[^@\s/]+@/gi, '$1<redacted>@');
}

/**
 * Connect read-only, run the audit, print its output, close. Exit codes:
 * 0 ok, 1 runtime error, 2 usage/config.
 */
export async function runReadOnlyAuditCli(options: {
  name: string;
  argv: readonly string[];
  usage: string;
  valueOptions?: readonly string[];
  booleanOptions?: readonly string[];
  /** Throw a `ReadOnlyAuditUsageError` here to refuse before connecting. */
  validate?: (parsed: ReturnType<typeof parseReadOnlyAuditArgs>) => void;
  run: (
    db: ReadOnlyAuditDb,
    parsed: ReturnType<typeof parseReadOnlyAuditArgs>,
  ) => Promise<string>;
}): Promise<void> {
  let parsed: ReturnType<typeof parseReadOnlyAuditArgs>;
  try {
    parsed = parseReadOnlyAuditArgs(
      options.argv,
      options.valueOptions,
      options.booleanOptions,
    );
    if (!parsed.help) options.validate?.(parsed);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
    return;
  }
  if (parsed.help) {
    console.log(options.usage);
    return;
  }
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required (use a read-only user).');
    process.exitCode = 2;
    return;
  }
  const target = describeMongoTarget(uri);
  if (!target) {
    console.error(
      'MONGO_URI is not a mongodb:// or mongodb+srv:// URI this audit can describe safely. Refusing to connect.',
    );
    process.exitCode = 2;
    return;
  }
  console.error(
    `${options.name}: target ${target.hosts.join(',')}/${
      target.database ?? '(driver default)'
    } (read-only)`,
  );
  let connection: mongoose.Connection | undefined;
  try {
    connection = await mongoose
      .createConnection(uri, {
        readPreference: 'secondaryPreferred',
        appName: options.name,
      })
      .asPromise();
    console.log(
      await options.run(readOnlyAuditDb(connection.db!, 120_000), parsed),
    );
  } catch (error) {
    const e = error as { name?: string; message?: string; codeName?: string };
    const detail =
      typeof e?.codeName === 'string'
        ? `${e.name ?? 'Error'} ${e.codeName}`
        : `${e?.name ?? 'Error'}: ${e?.message ?? String(error)}`;
    console.error(`${options.name} failed: ${redactSecrets(detail, uri)}`);
    process.exitCode = 1;
  } finally {
    await connection?.close().catch(() => undefined);
  }
}
