import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from 'node:fs';

import mongoose from 'mongoose';

import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';
import {
  type ParityPage,
  type ParitySide,
  compareAllUsers,
  mongoParitySide,
  resumeTokenCounts,
} from '../src/migration/parity/compare-all-users';
import { selectRawGatherer } from '../src/migration/parity/gather-for-user-raw';
import { readOnlySource } from '../src/migration/read-only-source';
import { describeMongoTarget, redactSecrets } from './audit-money-precision';
import {
  ReadOnlyAuditUsageError,
  parseReadOnlyAuditArgs,
} from './read-only-audit-cli';

/**
 * Every-user parity run (#3011, plan §9.5): the operator CLI around
 * `compareAllUsers` (src/migration/parity/compare-all-users.ts).
 *
 * Side A is the Mongo source. Side B is the target: Postgres once its gatherer
 * lands (refused until then, before anything connects), or a second Mongo
 * store for a rehearsal against a restored copy. Each Mongo side reads through
 * the read-only facade in one snapshot session, so all of its reads see the
 * `atClusterTime` of its first read, which the summary reports.
 *
 * Nothing here writes: no write method is reachable, any write-looking flag is
 * refused, and the run keeps no state. Output is JSON lines on stdout, members
 * as HMAC ids only; stderr carries the targets (hosts and database, never
 * credentials), the resume hint and error codes. The HMAC key is read from a
 * 0600 file and never printed, and neither is the file's path.
 */

const NAME = 'parity-all-users';
const DEFAULT_MAX_TIME_MS = 120_000;
const MIN_KEY_HEX = 64;

const USAGE = `${NAME}: the every-user parity oracle (#3011, plan §9.5). Read-only.

  npm run parity:all-users -w gogocash-api -- --target=<postgres|mongo> [options]

Side A is the Mongo source. Side B is the target:
  --target=postgres        the Postgres store; refused until its gatherer lands
                           (PARITY_BACKEND_NOT_IMPLEMENTED)
  --target=mongo           a second Mongo store, e.g. a restored copy

Options:
  --resume-after=<token>   continue after the member an earlier run's last
                           "page" line or resume hint names; the token carries
                           that run's counts, so this run's summary and exit
                           cover every run of the chain
  --page-size=<n>          member ids listed per side per page (1-10000, default 500)
  --concurrency=<n>        members gathered at once (1-64, default 4)
  --max-time-ms=<n>        time limit per read (1-3600000, default ${DEFAULT_MAX_TIME_MS})

Environment:
  PARITY_MONGO_URI         side A, a mongodb:// URI for a read-only user (required)
  PARITY_TARGET_MONGO_URI  side B for --target=mongo; must not be side A
  PARITY_HMAC_KEY_FILE     a regular file of mode 0600 holding the HMAC key as at
                           least 64 hex characters (required; never printed)

Each Mongo side reads in one snapshot session: every read sees the
atClusterTime of that side's first read, reported in the summary.

Output on stdout, JSON lines, value-free: {"type":"user",...} for each member
with a difference, {"type":"page",...} after each page, {"type":"summary",...}
at the end. Members appear only as HMAC ids.

Exit: 0 every member equal, in this run and in every earlier run of its resume
chain; 1 runtime error (resume with the token it prints); 2 usage or
configuration, including a token that was edited, that another key issued or
that no listed member matches; 3 differences found, in this run or an earlier
run of its chain.`;

type CliIo = {
  readonly argv: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /**
   * Specs only: opens a side in place of the Mongo connection, so the exit
   * codes and resume hints are tested without a server. The CLI passes none.
   */
  readonly openSide?: (uri: string, maxTimeMS: number) => Promise<OpenSide>;
};

type Config = {
  readonly sourceUri: string;
  readonly targetUri: string;
  readonly hmacKey: Buffer;
  readonly resumeAfter: string | null;
  readonly pageSize: number | undefined;
  readonly concurrency: number | undefined;
  readonly maxTimeMS: number;
};

type OpenSide = {
  readonly side: ParitySide;
  readonly close: () => Promise<void>;
};

/** Runs the CLI and returns its exit code. Exported for the specs. */
export async function parityAllUsersCli(io: CliIo): Promise<number> {
  let config: Config | null;
  try {
    config = readConfig(io);
  } catch (error) {
    if (!(error instanceof ReadOnlyAuditUsageError)) throw error;
    io.err(`${NAME}: ${error.message}`);
    return 2;
  }
  if (config === null) {
    io.out(USAGE);
    return 0;
  }

  const uris = [config.sourceUri, config.targetUri];
  const openSide = io.openSide ?? openMongoSide;
  const opened: OpenSide[] = [];
  let lastPage: ParityPage | null = null;
  try {
    for (const [label, uri] of [
      ['a', config.sourceUri],
      ['b', config.targetUri],
    ] as const) {
      const target = describeMongoTarget(uri);
      io.err(
        `${NAME}: side ${label} mongo ${target.hosts.join(',')}/${
          target.database ?? '(driver default)'
        } (read-only, snapshot session)`,
      );
      opened.push(await openSide(uri, config.maxTimeMS));
    }
    const summary = await compareAllUsers({
      a: opened[0].side,
      b: opened[1].side,
      hmacKey: config.hmacKey,
      resumeAfter: config.resumeAfter,
      pageSize: config.pageSize,
      concurrency: config.concurrency,
      onFinding: (finding) =>
        io.out(JSON.stringify({ type: 'user', ...finding })),
      onPage: (page) => {
        lastPage = page;
        io.out(JSON.stringify({ type: 'page', ...page }));
      },
    });
    io.out(JSON.stringify({ type: 'summary', ...summary }));
    return summary.equal ? 0 : 3;
  } catch (error) {
    io.err(`${NAME} failed: ${errorDetail(error, uris)}`);
    const code = (error as { code?: unknown })?.code;
    if (code === 'PARITY_RESUME_CURSOR_NOT_FOUND' || code === 'PARITY_CONFIG') {
      // The token itself is wrong, so resuming from it cannot help.
      return 2;
    }
    const resumeFrom = lastPage?.cursor ?? config.resumeAfter;
    if (resumeFrom !== null) {
      io.err(`${NAME}: resume with --resume-after=${resumeFrom}`);
      // Every "user" line printed so far is counted in that token.
      const differing =
        resumeTokenCounts(resumeFrom)?.users_with_differences ?? 0;
      if (differing > 0) {
        io.err(
          `${NAME}: ${differing} member${differing === 1 ? '' : 's'} with differences so far; the token carries them, so the resumed run cannot exit 0`,
        );
      }
    }
    return 1;
  } finally {
    for (const side of opened) await side.close();
  }
}

/** The validated configuration, or null for --help. Throws a usage error. */
function readConfig({ argv, env }: CliIo): Config | null {
  const parsed = parseReadOnlyAuditArgs(argv, [
    'target',
    'resume-after',
    'page-size',
    'concurrency',
    'max-time-ms',
  ]);
  if (parsed.help) return null;
  const value = (name: string): string | undefined => {
    const values = parsed.values[name] ?? [];
    if (values.length > 1) usage(`--${name} may be given once.`);
    return values[0];
  };

  const target = value('target');
  if (target === 'postgres') {
    // PARITY_BACKEND_NOT_IMPLEMENTED until the Postgres gatherer lands; the
    // lane that adds it wires a Postgres side here.
    try {
      selectRawGatherer('postgres', {});
    } catch (error) {
      usage(error instanceof Error ? error.message : 'PARITY_BACKEND_UNKNOWN');
    }
  }
  if (target !== 'mongo') usage('--target must be postgres or mongo.');

  const resumeAfter = value('resume-after') ?? null;
  if (resumeAfter !== null && resumeTokenCounts(resumeAfter) === null) {
    usage(
      '--resume-after must be a resume token exactly as an earlier run printed it.',
    );
  }
  const pageSize = integerOption(value('page-size'), 'page-size', 10_000);
  const concurrency = integerOption(value('concurrency'), 'concurrency', 64);
  const maxTimeMS =
    integerOption(value('max-time-ms'), 'max-time-ms', 3_600_000) ??
    DEFAULT_MAX_TIME_MS;

  const sourceUri = env.PARITY_MONGO_URI;
  if (!sourceUri) usage('PARITY_MONGO_URI is required (use a read-only user).');
  const source = describeMongoTarget(sourceUri);
  if (!source) {
    usage(
      'PARITY_MONGO_URI is not a mongodb:// or mongodb+srv:// URI this tool can describe safely.',
    );
  }
  const targetUri = env.PARITY_TARGET_MONGO_URI;
  if (!targetUri) {
    usage('PARITY_TARGET_MONGO_URI is required with --target=mongo.');
  }
  const targetDb = describeMongoTarget(targetUri);
  if (!targetDb) {
    usage(
      'PARITY_TARGET_MONGO_URI is not a mongodb:// or mongodb+srv:// URI this tool can describe safely.',
    );
  }
  if (
    [...source.hosts].sort().join(',') ===
      [...targetDb.hosts].sort().join(',') &&
    source.database === targetDb.database
  ) {
    usage(
      'PARITY_TARGET_MONGO_URI names the same store as PARITY_MONGO_URI; a store compared with itself proves nothing.',
    );
  }

  return {
    sourceUri,
    targetUri,
    hmacKey: readHmacKeyFile(env.PARITY_HMAC_KEY_FILE),
    resumeAfter,
    pageSize,
    concurrency,
    maxTimeMS,
  };
}

function integerOption(
  raw: string | undefined,
  name: string,
  max: number,
): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = /^[1-9]\d*$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed > max) {
    usage(`--${name} must be an integer from 1 to ${max}.`);
  }
  return parsed;
}

/**
 * The key from a regular 0600 file, opened without following a link, holding
 * at least 64 hex characters (surrounding whitespace ignored). Neither the key
 * nor the path appears in any message.
 */
function readHmacKeyFile(path: string | undefined): Buffer {
  if (!path) usage('PARITY_HMAC_KEY_FILE is required.');
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    usage(
      'PARITY_HMAC_KEY_FILE cannot be opened as a regular file without following a link.',
    );
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) usage('PARITY_HMAC_KEY_FILE must be a regular file.');
    if ((stat.mode & 0o077) !== 0) {
      usage(
        'PARITY_HMAC_KEY_FILE must have mode 0600 (no group or other access).',
      );
    }
    const text = readFileSync(fd, 'utf8').trim();
    if (
      text.length < MIN_KEY_HEX ||
      text.length % 2 !== 0 ||
      !/^[0-9a-fA-F]+$/.test(text)
    ) {
      usage(
        `PARITY_HMAC_KEY_FILE must hold at least ${MIN_KEY_HEX} hex characters.`,
      );
    }
    return Buffer.from(text, 'hex');
  } finally {
    closeSync(fd);
  }
}

async function openMongoSide(
  uri: string,
  maxTimeMS: number,
): Promise<OpenSide> {
  const connection = await mongoose
    .createConnection(uri, {
      readPreference: 'secondaryPreferred',
      ...scriptMongoAppNameOption('parity-all-users'),
    })
    .asPromise();
  const session = connection.getClient().startSession({ snapshot: true });
  const source = readOnlySource(connection.db, { maxTimeMS, session });
  return {
    side: mongoParitySide(source, session),
    close: async () => {
      await session.endSession().catch(() => undefined);
      await connection.close().catch(() => undefined);
    },
  };
}

/** A code for our own errors, a server code name, or a redacted message. */
function errorDetail(error: unknown, uris: readonly string[]): string {
  const e = error as {
    name?: string;
    message?: string;
    code?: unknown;
    codeName?: string;
  };
  // Server errors can quote document values; print their code only.
  if (typeof e?.codeName === 'string') {
    return `${e.name ?? 'Error'} ${e.codeName}`;
  }
  if (typeof e?.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(e.code)) {
    return e.code;
  }
  let detail = `${e?.name ?? 'Error'}: ${e?.message ?? String(error)}`;
  for (const uri of uris) detail = redactSecrets(detail, uri);
  return detail;
}

function usage(message: string): never {
  throw new ReadOnlyAuditUsageError(message);
}

if (require.main === module) {
  void parityAllUsersCli({
    argv: process.argv.slice(2),
    env: process.env,
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(
        `${NAME} failed: ${(error as { name?: string })?.name ?? 'Error'}\n`,
      );
      process.exitCode = 1;
    },
  );
}
