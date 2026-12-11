import { URL } from 'node:url';

import type { Pool } from 'pg';

import { resolveDataStoreConfig } from '../../config/data-store.config';
import { MigrationRunnerError, runMigrations } from './migration-runner';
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
  confirmTarget: string | undefined;
}

function parseArguments(argv: readonly string[]): CliArguments {
  let apply = false;
  let dryRun = false;
  let confirmTarget: string | undefined;
  for (const argument of argv) {
    if (argument === '--apply') apply = true;
    else if (argument === '--dry-run') dryRun = true;
    else if (argument.startsWith(CONFIRM_PREFIX)) {
      confirmTarget = argument.slice(CONFIRM_PREFIX.length);
    } else {
      // The argument is not printed: it could be the connection string.
      throw new CliRefusal(
        `unknown argument: use --dry-run (the default), or --apply with ${CONFIRM_PREFIX}<host>/<database>`,
      );
    }
  }
  if (apply && dryRun) {
    throw new CliRefusal('--apply and --dry-run contradict each other');
  }
  return { apply, confirmTarget };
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
    // messages are fixed text and hold no part of the URL. Prefer
    // POSTGRES_MIGRATE_URL when set so migrations run on an unpooled host.
    const migrateUrl = options.env.POSTGRES_MIGRATE_URL?.trim();
    env = {
      ...options.env,
      ...(migrateUrl ? { POSTGRES_URL: migrateUrl } : {}),
      DATA_STORE: 'postgres',
    };
    const config = resolveDataStoreConfig(env);
    if (config.postgres === null) {
      throw new CliRefusal('the Postgres settings are not available');
    }
    if (new URL(config.postgres.url).hostname.includes('-pooler.')) {
      throw new CliRefusal(
        'refusing pooled host (-pooler.): set POSTGRES_MIGRATE_URL to a direct (unpooled) host',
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
      apply: args.apply,
      dir: options.migrationsDir,
    });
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
