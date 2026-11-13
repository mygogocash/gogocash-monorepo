/**
 * #2867: counts, one collection at a time, how many stored values on each
 * Mixed id path are strings, and says per collection whether a switch to a real
 * ObjectId path can follow (`ready`), needs a backfill, needs a look, or needs
 * a re-run. Founder-locked collections (point/, withdraw/, the referral schema
 * files, admin/wallets) are left out and listed for the founder.
 *
 * A DRY RUN BY DEFAULT: without `--run` it prints its plan and contacts no
 * database, even when MONGO_URI is set. It never reads `.env`; set MONGO_URI in
 * the command. READ ONLY: it has no write mode, refuses write-looking flags,
 * reads from a secondary and prints counts only (no ids, names or values).
 *
 * Plan (no database):
 *   npm run audit:mixed-object-id-collections -w gogocash-api
 * Count (a read-only user; the target must be typed back):
 *   MONGO_URI='<read-only uri naming its database>' \
 *     npm run audit:mixed-object-id-collections -w gogocash-api -- \
 *     --run --confirm-target=<hosts>/<database>
 * In the API image there is no npm (and MONGO_URI is already set there):
 *   cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs \
 *     scripts/count-mixed-object-id-collections.ts --run --confirm-target=<hosts>/<database>
 * One collection: add --collection=<name> (repeatable). One that timed out:
 * --collection=<name> --max-time-ms=600000. Progress and the summary go to
 * stderr; stdout carries one JSON report, so `> preview.json` keeps it clean.
 * Run it on preview and on production: a switch needs `ready` from both.
 * Exit codes: 0 done (even when some collections read incomplete or not-found:
 * read the verdicts, not the exit code), 1 failed while connecting or counting,
 * 2 refused before connecting.
 */
import mongoose from 'mongoose';

import {
  buildMixedIdReport,
  countPlannedCollections,
  formatMixedIdDryRun,
  formatMixedIdResultLine,
  formatMixedIdSummary,
  parseMixedIdCollectionsArgs,
  planMixedIdCollections,
} from '../src/audit/mixed-object-id-collections';
import { MIXED_OBJECT_ID_PATHS } from '../src/audit/mixed-object-id-paths';
import type { MixedIdCountDb } from '../src/audit/mixed-object-id-strings';
import {
  ReadOnlyAuditUsageError,
  describeMongoTarget,
  redactSecrets,
} from './read-only-audit-cli';

const TAG = '[count-mixed-object-id-collections]';

export type MixedIdCollectionsDeps = {
  connect: (
    uri: string,
  ) => Promise<{ db: MixedIdCountDb; close: () => Promise<void> }>;
  /** stdout: the dry-run text, or the JSON report. */
  out: (text: string) => void;
  /** stderr: the banner, one line per collection, the summary and any error. */
  err: (text: string) => void;
};

/** Turn a plain parse or plan error into a usage error (exit 2). */
function asUsage<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    throw new ReadOnlyAuditUsageError(
      error instanceof Error ? error.message : String(error),
    );
  }
}

/** The `<hosts>/<database>` the operator must type back, from MONGO_URI. */
function expectedTarget(uri: string | undefined): string {
  if (!uri) {
    throw new ReadOnlyAuditUsageError(
      'MONGO_URI is required (use a read-only user).',
    );
  }
  if (uri.includes('#')) {
    throw new ReadOnlyAuditUsageError(
      "MONGO_URI contains a '#' fragment, which the driver ignores. Remove it so the confirmed target names the database that is read.",
    );
  }
  const target = describeMongoTarget(uri);
  if (!target) {
    throw new ReadOnlyAuditUsageError(
      'MONGO_URI cannot be described safely (expected a mongodb:// or mongodb+srv:// URI). Refusing to connect.',
    );
  }
  if (!target.database) {
    throw new ReadOnlyAuditUsageError(
      'MONGO_URI must name its database explicitly.',
    );
  }
  return `${target.hosts.join(',')}/${target.database}`;
}

/** A failure as one redacted line: a driver error by name and code only. */
function describeFailure(error: unknown, uri: string): string {
  if (error instanceof ReadOnlyAuditUsageError) {
    return redactSecrets(error.message, uri);
  }
  const failure = error as {
    name?: string;
    message?: string;
    codeName?: string;
  };
  const detail =
    typeof failure?.codeName === 'string'
      ? `${failure.name ?? 'Error'} ${failure.codeName}`
      : `${failure?.name ?? 'Error'}: ${failure?.message ?? String(error)}`;
  return redactSecrets(detail, uri);
}

/**
 * Parse, plan, and either print the plan (the default) or count. Everything it
 * touches comes in through `deps`, so a spec can prove that no connection is
 * opened without `--run`. Returns the exit code.
 */
export async function runMixedIdCollectionsCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  deps: MixedIdCollectionsDeps,
): Promise<0 | 1 | 2> {
  const uri = env.MONGO_URI ?? '';
  try {
    const options = asUsage(() => parseMixedIdCollectionsArgs(argv));
    const plan = asUsage(() =>
      planMixedIdCollections(MIXED_OBJECT_ID_PATHS, {
        only: options.collections,
      }),
    );
    if (!options.run) {
      deps.out(formatMixedIdDryRun(plan));
      return 0;
    }
    const target = expectedTarget(env.MONGO_URI);
    if (options.confirmTarget !== target) {
      // Printed as it is, not thrown: redaction would hide the hint whenever the
      // user name equals the database or a host label, and it holds no credential.
      deps.err(`${TAG} Run with --confirm-target=${target}.`);
      return 2;
    }
    deps.err(
      `${TAG} mode: READ ONLY (this tool never writes); target ${target}; ${plan.planned.length} collections`,
    );
    const { db, close } = await deps.connect(uri);
    try {
      const results = await countPlannedCollections(
        db,
        plan,
        { maxTimeMS: options.maxTimeMS },
        (result) => deps.err(formatMixedIdResultLine(result)),
      );
      deps.out(
        JSON.stringify(buildMixedIdReport(target, plan, results), null, 2),
      );
      deps.err(formatMixedIdSummary(results, plan));
    } finally {
      await close().catch(() => undefined);
    }
    return 0;
  } catch (error) {
    deps.err(`${TAG} ${describeFailure(error, uri)}`);
    return error instanceof ReadOnlyAuditUsageError ? 2 : 1;
  }
}

/**
 * Open a connection that prefers a secondary, so a count does not load the
 * primary, and names itself in the server log. The caller closes it.
 */
export async function connectReadOnly(
  uri: string,
): Promise<{ db: MixedIdCountDb; close: () => Promise<void> }> {
  const connection = await mongoose
    .createConnection(uri, {
      readPreference: 'secondaryPreferred',
      appName: 'count-mixed-object-id-collections',
    })
    .asPromise();
  const db = connection.db;
  if (!db) {
    await connection.close();
    throw new Error('The Mongo connection has no database handle.');
  }
  return {
    db: db as unknown as MixedIdCountDb,
    close: () => connection.close(),
  };
}

async function main(): Promise<void> {
  process.exitCode = await runMixedIdCollectionsCli(
    process.argv.slice(2),
    process.env,
    {
      connect: connectReadOnly,
      out: (text) => console.log(text),
      err: (text) => console.error(text),
    },
  );
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      `${TAG} ${describeFailure(error, process.env.MONGO_URI ?? '')}`,
    );
    process.exitCode = 1;
  });
}
