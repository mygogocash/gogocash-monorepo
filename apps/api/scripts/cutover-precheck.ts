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
  type HoldCanary,
  runCutoverPrecheck,
  summarizeCutoverPrecheck,
} from '../src/migration/cutover/precheck';
import {
  createInboundHold,
  inboundHoldCanary,
  readInboundHoldMode,
  readHoldKeyFile,
  memoryHoldStore,
} from '../src/migration/inbound-hold';
import {
  type ReadOnlySource,
  readOnlySource,
} from '../src/migration/read-only-source';
import { describeMongoTarget, redactSecrets } from './audit-money-precision';
import {
  ReadOnlyAuditUsageError,
  parseReadOnlyAuditArgs,
} from './read-only-audit-cli';

/**
 * The T-15 cutover precheck (#3011, plan §9.4): the operator CLI around
 * `runCutoverPrecheck` (src/migration/cutover/precheck.ts).
 *
 * Nothing here writes: the checks read through the read-only facade, any
 * write-looking flag is refused, and the run keeps no state. Output is JSON
 * lines on stdout, value-free: check names, statuses, counts and HMAC ids.
 * stderr carries the target (hosts and database, never credentials) and error
 * codes. The HMAC key is read from a 0600 file and never printed, and neither
 * is the file's path.
 */

const NAME = 'cutover-precheck';
const DEFAULT_MAX_TIME_MS = 60_000;
const MIN_KEY_HEX = 64;

/** An instant with an explicit zone, so a Bangkok time cannot read as UTC. */
const ZONED_INSTANT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/;

const USAGE = `${NAME}: the plan §9.4 T-15 cutover precheck (#3011). Read-only.

In the api container (the runtime image has no npm; no -- separator):
  cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/cutover-precheck.ts --ssv-paused-since=<instant> [options]

On a developer machine:
  npm run cutover:precheck -w gogocash-api -- --ssv-paused-since=<instant> [options]

Required:
  --ssv-paused-since=<instant>  when the redeploy carrying
                                REWARDED_ADS_PERMIT_ISSUANCE_PAUSED=1 converged:
                                the last replica without the pause had stopped
                                serving. Not the new replica's
                                "rewarded-ads permit-issuance=paused" boot line:
                                in a rolling deploy an old replica can still
                                issue a permit after it, and that FAIL never
                                clears on a re-run; re-run with the converged
                                time instead. ISO 8601 with a zone, e.g.
                                2026-10-04T09:45:00Z or 2026-10-04T16:45:00+07:00

Options:
  --id-cap=<n>             HMAC ids listed per check (1-1000, default 20)
  --max-time-ms=<n>        time limit per read (1-3600000, default ${DEFAULT_MAX_TIME_MS})

Environment:
  CUTOVER_PRECHECK_MONGO_URI       a mongodb:// or mongodb+srv:// URI for a
                                   read-only user, naming the database in its
                                   path, e.g. mongodb+srv://<host>/<database>
                                   (required)
  CUTOVER_PRECHECK_HMAC_KEY_FILE   a regular file of mode 0600 holding the HMAC key
                                   as at least 64 hex characters (required; never
                                   printed)

Checks, each PASS, FAIL or SKIPPED:
  store_present                    the database holds withdrawals (not empty or
                                   mistyped, where every other check would pass)
  withdrawals_broadcast:<rail>     0 withdrawals that may be on chain and
                                   unconfirmed
  reservations_provider_started    0 affiliate mints with an unknown provider outcome
  outbox_drained:<collection>      0 unsettled rows in each outbox
  lease_free:<collection>.<field>  0 leases held, 0 claimed jobs running
  ssv_issuance_paused              0 rewarded-ad permits created since the pause
  hold_canary                      PASS when INBOUND_HOLD_ENABLED=1 and the
                                   canary capture answers 200; SKIPPED
                                   (HOLD_NOT_BUILT) while the hold is off

Output on stdout, JSON lines, value-free: {"type":"check",...} per check, then
{"type":"summary",...}. Rows appear only as counts and HMAC ids.

Exit: 0 no check failed; 1 runtime error; 2 usage or configuration; 3 at least
one check failed.`;

type OpenSource = {
  readonly source: ReadOnlySource;
  readonly close: () => Promise<void>;
};

type CliIo = {
  readonly argv: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly out: (line: string) => void;
  readonly err: (line: string) => void;
  /**
   * Specs only: opens a source in place of the Mongo connection, so the exit
   * codes are tested without a server. The CLI passes none.
   */
  readonly openSource?: (uri: string, maxTimeMS: number) => Promise<OpenSource>;
  /** Specs only: the clock. The CLI passes none. */
  readonly now?: () => Date;
};

type Config = {
  readonly uri: string;
  /** The URI's hosts and database, for stderr. Never its credentials. */
  readonly target: { readonly hosts: string[]; readonly database: string };
  readonly hmacKey: Buffer;
  readonly ssvPausedSince: Date;
  readonly idCap: number | undefined;
  readonly maxTimeMS: number;
};

/** Runs the CLI and returns its exit code. Exported for the specs. */
export async function cutoverPrecheckCli(io: CliIo): Promise<number> {
  const now = io.now?.() ?? new Date();
  let config: Config | null;
  try {
    config = readConfig(io, now);
  } catch (error) {
    if (!(error instanceof ReadOnlyAuditUsageError)) throw error;
    io.err(`${NAME}: ${error.message}`);
    return 2;
  }
  if (config === null) {
    io.out(USAGE);
    return 0;
  }

  const { hosts, database } = config.target;
  io.err(`${NAME}: mongo ${hosts.join(',')}/${database} (read-only)`);
  let opened: OpenSource | null = null;
  try {
    opened = await (io.openSource ?? openMongoSource)(
      config.uri,
      config.maxTimeMS,
    );
    const results = await runCutoverPrecheck({
      source: opened.source,
      hmacKey: config.hmacKey,
      now,
      ssvPausedSince: config.ssvPausedSince,
      idCap: config.idCap,
      holdCanary: resolveHoldCanary(io.env),
    });
    for (const result of results) {
      io.out(JSON.stringify({ type: 'check', ...result }));
    }
    const summary = summarizeCutoverPrecheck(results);
    io.out(
      JSON.stringify({
        type: 'summary',
        checked_at: now.toISOString(),
        ssv_paused_since: config.ssvPausedSince.toISOString(),
        ...summary,
      }),
    );
    return summary.ok ? 0 : 3;
  } catch (error) {
    io.err(`${NAME} failed: ${errorDetail(error, config.uri)}`);
    return 1;
  } finally {
    await opened?.close();
  }
}

/** The validated configuration, or null for --help. Throws a usage error. */
function readConfig({ argv, env }: CliIo, now: Date): Config | null {
  const parsed = parseReadOnlyAuditArgs(argv, [
    'ssv-paused-since',
    'id-cap',
    'max-time-ms',
  ]);
  if (parsed.help) return null;
  const value = (name: string): string | undefined => {
    const values = parsed.values[name] ?? [];
    if (values.length > 1) usage(`--${name} may be given once.`);
    return values[0];
  };

  const pausedRaw = value('ssv-paused-since');
  if (pausedRaw === undefined) {
    usage(
      '--ssv-paused-since is required: when the redeploy carrying the permit-issuance pause converged.',
    );
  }
  const ssvPausedSince = new Date(pausedRaw);
  if (
    !ZONED_INSTANT.test(pausedRaw) ||
    Number.isNaN(ssvPausedSince.getTime())
  ) {
    usage(
      '--ssv-paused-since must be an ISO 8601 instant with a zone, e.g. 2026-10-04T09:45:00Z.',
    );
  }
  if (ssvPausedSince.getTime() > now.getTime()) {
    usage('--ssv-paused-since is in the future.');
  }
  const idCap = integerOption(value('id-cap'), 'id-cap', 1_000);
  const maxTimeMS =
    integerOption(value('max-time-ms'), 'max-time-ms', 3_600_000) ??
    DEFAULT_MAX_TIME_MS;

  const uri = env.CUTOVER_PRECHECK_MONGO_URI;
  if (!uri) {
    usage('CUTOVER_PRECHECK_MONGO_URI is required (use a read-only user).');
  }
  const target = describeMongoTarget(uri);
  if (!target) {
    usage(
      'CUTOVER_PRECHECK_MONGO_URI is not a mongodb:// or mongodb+srv:// URI this tool can describe safely.',
    );
  }
  // Without a path the driver reads its default database, which holds none of
  // the checked collections, so every row check would pass.
  if (target.database === null) {
    usage(
      'CUTOVER_PRECHECK_MONGO_URI must name the database in its path (mongodb+srv://<host>/<database>).',
    );
  }

  return {
    uri,
    target: { hosts: target.hosts, database: target.database },
    hmacKey: readHmacKeyFile(env.CUTOVER_PRECHECK_HMAC_KEY_FILE),
    ssvPausedSince,
    idCap,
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
 * nor the path appears in any message. Same rules as parity-all-users.ts.
 */
function readHmacKeyFile(path: string | undefined): Buffer {
  const label = 'CUTOVER_PRECHECK_HMAC_KEY_FILE';
  if (!path) usage(`${label} is required.`);
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    usage(
      `${label} cannot be opened as a regular file without following a link.`,
    );
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) usage(`${label} must be a regular file.`);
    if ((stat.mode & 0o077) !== 0) {
      usage(`${label} must have mode 0600 (no group or other access).`);
    }
    const text = readFileSync(fd, 'utf8').trim();
    if (
      text.length < MIN_KEY_HEX ||
      text.length % 2 !== 0 ||
      !/^[0-9a-fA-F]+$/.test(text)
    ) {
      usage(`${label} must hold at least ${MIN_KEY_HEX} hex characters.`);
    }
    return Buffer.from(text, 'hex');
  } finally {
    closeSync(fd);
  }
}

async function openMongoSource(
  uri: string,
  maxTimeMS: number,
): Promise<OpenSource> {
  const connection = await mongoose
    .createConnection(uri, {
      readPreference: 'secondaryPreferred',
      ...scriptMongoAppNameOption('cutover-precheck'),
    })
    .asPromise();
  // readConfig refused a URI without a database; this guards the driver.
  if (connection.db.databaseName !== describeMongoTarget(uri)?.database) {
    await connection.close().catch(() => undefined);
    throw Object.assign(
      new Error('Connected database does not match the URI.'),
      { code: 'DATABASE_MISMATCH' },
    );
  }
  return {
    source: readOnlySource(connection.db, { maxTimeMS }),
    close: async () => {
      await connection.close().catch(() => undefined);
    },
  };
}

/** A code for our own errors, a server code name, or a redacted message. */
function errorDetail(error: unknown, uri: string): string {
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
  return redactSecrets(
    `${e?.name ?? 'Error'}: ${e?.message ?? String(error)}`,
    uri,
  );
}

/**
 * When the hold is on, probe one synthetic capture through the X5 service
 * (memory store — the canary proves capture + encrypt, not Nest wiring).
 * When off, omit the port so hold_canary stays SKIPPED / HOLD_NOT_BUILT.
 */
function resolveHoldCanary(env: NodeJS.ProcessEnv): HoldCanary | undefined {
  const mode = readInboundHoldMode(env);
  if (!mode.enabled) return undefined;
  let key: Buffer;
  try {
    key = readHoldKeyFile(env.INBOUND_HOLD_KEY_FILE);
  } catch {
    // Probe will fail closed with HOLD_CANARY_FAILED — never echo the path.
    return {
      async probe() {
        throw new Error('HOLD_KEY_UNREADABLE');
      },
    };
  }
  const hold = createInboundHold({
    enabled: true,
    key,
    store: memoryHoldStore(),
  });
  return inboundHoldCanary(hold, { enabled: true });
}

function usage(message: string): never {
  throw new ReadOnlyAuditUsageError(message);
}

if (require.main === module) {
  void cutoverPrecheckCli({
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
