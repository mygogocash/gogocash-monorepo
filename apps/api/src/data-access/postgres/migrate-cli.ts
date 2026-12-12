import { URL } from 'node:url';

import type { Pool } from 'pg';

import { resolveDataStoreConfig } from '../../config/data-store.config';
import {
  MigrationRunnerError,
  runMigrations,
  type MigrationReport,
  type MigrationStatus,
} from './migration-runner';
import { createPostgresPool } from './postgres-pool';
import {
  POSTGRES_URL_DRIVER_MESSAGES,
  readDriverPostgresUrl,
} from './read-driver-url';
import { redactedDriverError } from './redacted-driver-error';

/**
 * The operator command behind `scripts/postgres-migrate.ts` (#6408 PR C).
 * The script is a thin entry; the logic is here so a spec can run it.
 *
 * It reads `POSTGRES_URL` through the app's own checks, including the
 * production gate (`POSTGRES_PRODUCTION_ENABLED=1`, the app's rule and the
 * app's message). It needs no `DATA_STORE=postgres`. It is a dry run unless
 * `--apply --confirm-target=<host>/<database>` is given. It prints the target
 * as host and database only, and file names, statuses and counts. It never
 * prints the URL, the user or the password: a failure from the driver is
 * printed through `redactedDriverError`.
 *
 * `--verify` is the read-only check (#9080). It connects with
 * `POSTGRES_VERIFY_URL` and nothing else, so a login that may only read
 * `schema_migrations` is enough and the owner's address is never used. It
 * runs the dry run (a READ ONLY transaction that creates nothing), prints the
 * schema head the files expect beside the one the database records, and
 * exits 1 when anything is pending, changed or missing. It refuses
 * `--apply`, `--dry-run` and `--confirm-target` beside it.
 */

/** The schema the app reads its tables from: the default of its pool. */
const TARGET_SCHEMA = 'public';
const CONFIRM_PREFIX = '--confirm-target=';

export interface MigrateCliOptions {
  /** The arguments after the script name. */
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
  /** The pool of the run; the app's guarded pool by default. */
  createPool?: (env: NodeJS.ProcessEnv) => Pick<Pool, 'connect' | 'end'> | null;
  /** The folder of the SQL files; the real one by default. */
  migrationsDir?: string;
}

/** A refusal with fixed text, printed as it is. */
class CliRefusal extends Error {}

interface CliArguments {
  apply: boolean;
  verify: boolean;
  confirmTarget: string | undefined;
}

/** What `--verify` prints: the dry run's report, the two heads and the drift. */
interface VerifyReport extends Omit<MigrationReport, 'mode'> {
  mode: 'verify';
  /** The last file in the folder: the schema head this code expects. */
  expectedHead: string;
  /** The highest name the database records, or null when it records none. */
  liveHead: string | null;
  /** True only when no file is pending or changed and no recorded name is missing. */
  inSync: boolean;
  drift: { pending: string[]; changed: string[]; missing: string[] };
}

function parseArguments(argv: readonly string[]): CliArguments {
  let apply = false;
  let dryRun = false;
  let verify = false;
  let confirmTarget: string | undefined;
  for (const argument of argv) {
    if (argument === '--apply') apply = true;
    else if (argument === '--dry-run') dryRun = true;
    else if (argument === '--verify') verify = true;
    else if (argument.startsWith(CONFIRM_PREFIX)) {
      confirmTarget = argument.slice(CONFIRM_PREFIX.length);
    } else {
      // The argument is not printed: it could be the connection string.
      throw new CliRefusal(
        `unknown argument: use --dry-run (the default), --verify, or --apply with ${CONFIRM_PREFIX}<host>/<database>`,
      );
    }
  }
  if (apply && dryRun) {
    throw new CliRefusal('--apply and --dry-run contradict each other');
  }
  if (verify && (apply || dryRun || confirmTarget !== undefined)) {
    throw new CliRefusal(
      '--verify only reads: give it alone, without --apply, --dry-run or --confirm-target',
    );
  }
  return { apply, verify, confirmTarget };
}

/** The dry run's report as the check reads it: which head, and what drifted. */
function toVerifyReport(report: MigrationReport): VerifyReport {
  const named = (status: MigrationStatus) =>
    report.files
      .filter((file) => file.status === status)
      .map((file) => file.name);
  const drift = {
    pending: named('pending'),
    changed: named('changed'),
    missing: [...report.missing],
  };
  // Every name the record holds: the files it ran (the same or changed since)
  // and the names with no file. The four-digit number leads, so they sort.
  const recordedNames = [
    ...named('applied'),
    ...drift.changed,
    ...drift.missing,
  ].sort();
  return {
    ...report,
    mode: 'verify',
    // The runner refuses a folder with no file before it connects.
    expectedHead: report.files[report.files.length - 1].name,
    liveHead:
      recordedNames.length > 0 ? recordedNames[recordedNames.length - 1] : null,
    inSync:
      drift.pending.length === 0 &&
      drift.changed.length === 0 &&
      drift.missing.length === 0,
    drift,
  };
}

/** `<host>/<database>`, from the driver's own reading of the checked URL. */
function describeTarget(url: string): string {
  const read = readDriverPostgresUrl(url, new URL(url), {
    allowRootCert: () => false,
    messages: POSTGRES_URL_DRIVER_MESSAGES,
  });
  return `${read.host}/${read.database}`;
}

function reportFailure(error: unknown, target: string): number {
  if (error instanceof CliRefusal) {
    console.error(error.message);
  } else if (error instanceof MigrationRunnerError) {
    // Its message is file names and fixed text.
    if (error.report !== undefined) {
      console.log(JSON.stringify({ target, ...error.report }, null, 2));
    }
    console.error(error.message);
  } else {
    // A driver's own error names the user, the database or the host.
    console.error(
      redactedDriverError('the migration run failed', error).message,
    );
  }
  return 1;
}

/** Runs the command and returns the exit code: 0, or 1 for any refusal or failure. */
export async function runPostgresMigrateCli(
  options: MigrateCliOptions,
): Promise<number> {
  let args: CliArguments;
  let env: NodeJS.ProcessEnv;
  let target: string;
  try {
    args = parseArguments(options.argv);
    // The store is forced to Postgres so the app's own checks all run: the
    // production gate, the URL, the TLS rule and the PG* variables. Their
    // messages are fixed text and hold no part of the URL.
    if (args.verify) {
      // The check's own login, and no other: it never falls back to the
      // owner's POSTGRES_MIGRATE_URL or to POSTGRES_URL.
      const verifyUrl = options.env.POSTGRES_VERIFY_URL?.trim();
      if (!verifyUrl) {
        throw new CliRefusal(
          '--verify connects with POSTGRES_VERIFY_URL only, and it is not set',
        );
      }
      env = { ...options.env, POSTGRES_URL: verifyUrl, DATA_STORE: 'postgres' };
      delete env.POSTGRES_MIGRATE_URL;
    } else {
      // Prefer POSTGRES_MIGRATE_URL when set so migrations run on an unpooled
      // host.
      const migrateUrl = options.env.POSTGRES_MIGRATE_URL?.trim();
      env = {
        ...options.env,
        ...(migrateUrl ? { POSTGRES_URL: migrateUrl } : {}),
        DATA_STORE: 'postgres',
      };
    }
    const config = resolveDataStoreConfig(env);
    if (config.postgres === null) {
      throw new CliRefusal('the Postgres settings are not available');
    }
    if (new URL(config.postgres.url).hostname.includes('-pooler.')) {
      const variable = args.verify
        ? 'POSTGRES_VERIFY_URL'
        : 'POSTGRES_MIGRATE_URL';
      throw new CliRefusal(
        `refusing pooled host (-pooler.): set ${variable} to a direct (unpooled) host`,
      );
    }
    target = describeTarget(config.postgres.url);
    if (args.apply && args.confirmTarget !== target) {
      throw new CliRefusal(`--apply needs ${CONFIRM_PREFIX}${target}`);
    }
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : 'the settings are not valid',
    );
    return 1;
  }

  let pool: Pick<Pool, 'connect' | 'end'> | null = null;
  try {
    pool = (options.createPool ?? createPostgresPool)(env);
    if (pool === null) {
      throw new CliRefusal('the Postgres settings are not available');
    }
    const report = await runMigrations(pool, TARGET_SCHEMA, {
      // The check never applies: the dry run reads the record in a READ ONLY
      // transaction and creates nothing, not even the record table.
      apply: args.verify ? false : args.apply,
      dir: options.migrationsDir,
    });
    if (args.verify) {
      const verified = toVerifyReport(report);
      console.log(JSON.stringify({ target, ...verified }, null, 2));
      return verified.inSync ? 0 : 1;
    }
    console.log(JSON.stringify({ target, ...report }, null, 2));
    // A changed file or a recorded file with no file is a refusal, also in a
    // dry run. A pending file is not: that is what a dry run is for.
    return report.counts.changed > 0 || report.counts.missing > 0 ? 1 : 0;
  } catch (error) {
    return reportFailure(error, target);
  } finally {
    await pool?.end().catch(() => undefined);
  }
}
