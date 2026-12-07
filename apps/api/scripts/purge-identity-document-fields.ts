/**
 * Remove the `id_card` and `passport` values from every user document.
 *
 * Collection of both fields was withdrawn: they were client-writable through the
 * profile form, validated for format only, never verified against anything, and
 * read by nothing. The withdrawal review summary explicitly withholds them, GA4
 * blocks the key names, and no KYC, AML or identity-verification code exists in
 * this repo. Holding a Thai national ID with no purpose is a data-minimisation
 * problem (PDPA s.22), and the fix for "we hold this for no reason" is to stop
 * holding it rather than to protect it better.
 *
 * Removing the `@Prop` from the schema stopped Mongoose reading and writing the
 * fields. It did NOT delete anything — the values are still in Mongo, now
 * invisible to the application, which is the worst of both worlds: retained
 * without a purpose AND without a reader that would notice. This script is what
 * actually deletes them, and it must be run once per environment.
 *
 * ⚠️ IRREVERSIBLE. `$unset` on a national ID or passport number cannot be undone
 * and the value exists nowhere else — there is no source to re-derive it from.
 * The rollback is a mongodump taken before APPLY and nothing else. That is the
 * intended outcome, but take the dump.
 *
 * Run (dry run is the DEFAULT, matching backfill-gototrack-detection-retention —
 * this script only removes):
 *
 *   npm run purge:identity-documents:dry     # counts only, writes nothing
 *   npm run purge:identity-documents:apply   # writes
 *
 * Flags: --apply, --dry-run. Reads MONGO_URI from the environment.
 *
 * MUST run in-container. `MONGO_URI` is `mongodb.railway.internal` in both
 * preview and production, so a laptop cannot resolve it and `railway run` does
 * not help — it injects variables into a LOCAL process. `railway ssh` re-parses
 * its arguments, so pass the whole command as ONE quoted argument, and note
 * WORKDIR is already `/app/apps/api`:
 *
 *   railway ssh --environment production --service gogocash-api -- 'node -r ./scripts/register-swc-runtime.cjs scripts/purge-identity-document-fields.ts --dry-run'
 *
 * Idempotent: the filter excludes documents that no longer carry either field, so
 * a re-run reports zero and changes nothing.
 *
 * Order note — run this AFTER the code change is deployed, not before. Purging
 * while the old build is still serving would let a member re-enter a number
 * through the profile form and repopulate the field behind the script.
 */

import 'dotenv/config';
import mongoose, { Model } from 'mongoose';
import type { Pool } from 'pg';
import {
  pgSql,
  pgTable,
  toPgExecutor,
} from '../src/data-access/postgres/pg-sql';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  createScriptPgPool,
  describePgTarget,
  resolveScriptDataStore,
} from './pg-script-client';

/**
 * The withdrawn identity-document fields.
 *
 * Deliberately literal strings rather than a reference to the schema: the whole
 * point is that these are no longer declared on `UserSchema`, so there is nothing
 * left to import. A future reader should not "fix" this by wiring it back to the
 * model.
 */
export const IDENTITY_DOCUMENT_FIELDS = ['id_card', 'passport'] as const;

export type PurgeOptions = { apply: boolean };

export function parsePurgeOptions(argv: readonly string[]): PurgeOptions {
  // `--dry-run` beats `--apply`: an operator passing both is contradicting
  // themselves, and this script destroys data, so ambiguity must never resolve
  // to the destructive reading.
  return {
    apply: argv.includes('--apply') && !argv.includes('--dry-run'),
  };
}

/**
 * Documents still carrying either field, including ones holding the empty-string
 * schema default. The default is worth removing too: an `id_card: ''` key is a
 * column that invites the next reader to start using it again.
 */
export function identityDocumentFilter() {
  return {
    $or: IDENTITY_DOCUMENT_FIELDS.map((field) => ({
      [field]: { $exists: true },
    })),
  };
}

/** Rows holding a NON-empty value — the ones where real data is destroyed. */
export function populatedIdentityDocumentFilter() {
  return {
    $or: IDENTITY_DOCUMENT_FIELDS.map((field) => ({
      [field]: { $exists: true, $nin: ['', null] },
    })),
  };
}

export function buildPurgeUpdate() {
  return {
    $unset: Object.fromEntries(
      IDENTITY_DOCUMENT_FIELDS.map((field) => [field, '']),
    ),
  };
}

const log = (message: string) =>
  console.log(`[purge-identity-document-fields] ${message}`);

export async function runPurgeIdentityDocumentFieldsCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  deps: { connectPg?: (uri: string) => Promise<Pool> } = {},
): Promise<number> {
  const options = parsePurgeOptions(argv);
  const store = resolveScriptDataStore(env);

  if (store === 'postgres') {
    const pgUri = env.POSTGRES_URL?.trim();
    const target = describePgTarget(pgUri);
    log(
      options.apply
        ? `mode: APPLY (writes) target=${target.target}`
        : `mode: DRY RUN (writes nothing) target=${target.target}`,
    );
    const pool = deps.connectPg
      ? await deps.connectPg(pgUri!)
      : createScriptPgPool(pgUri!, {
          applicationName: 'purge-identity-document-fields',
        });
    const db = toPgExecutor(pool);
    const usersTable = pgTable('users');
    try {
      const counts = await db.queryOne<{
        total: number;
        carrying_key: number;
        populated: number;
      }>(pgSql`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (
            WHERE extra IS NOT NULL AND (extra ? 'id_card' OR extra ? 'passport')
          )::int AS carrying_key,
          COUNT(*) FILTER (
            WHERE extra IS NOT NULL AND (
              (extra ? 'id_card' AND jsonb_typeof(extra->'id_card') <> 'null' AND extra->>'id_card' <> '')
              OR (extra ? 'passport' AND jsonb_typeof(extra->'passport') <> 'null' AND extra->>'passport' <> '')
            )
          )::int AS populated
        FROM ${usersTable}
      `);
      const total = counts?.total ?? 0;
      const carryingKey = counts?.carrying_key ?? 0;
      const populated = counts?.populated ?? 0;

      log(`user documents total: ${total}`);
      log(`carrying either key (including empty defaults): ${carryingKey}`);
      log(
        `⚠️  holding a REAL identity number — APPLY destroys these: ${populated}`,
      );

      if (!options.apply) {
        log(
          'dry run complete — nothing was written. Re-run with --apply to write.',
        );
        return 0;
      }

      if (carryingKey === 0) {
        log('nothing to purge — already clean.');
        return 0;
      }

      const modified = await db.execute(pgSql`
        UPDATE ${usersTable}
        SET extra = CASE
          WHEN (extra - 'id_card' - 'passport') = '{}'::jsonb THEN NULL
          ELSE (extra - 'id_card' - 'passport')
        END
        WHERE extra IS NOT NULL
          AND (extra ? 'id_card' OR extra ? 'passport')
      `);
      log(`purged: matched=${carryingKey} modified=${modified}`);

      const after = await db.queryOne<{ remaining: number }>(pgSql`
        SELECT COUNT(*)::int AS remaining
        FROM ${usersTable}
        WHERE extra IS NOT NULL
          AND (extra ? 'id_card' OR extra ? 'passport')
      `);
      log(`remaining documents carrying either key: ${after?.remaining ?? 0}`);
      return 0;
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  const mongoUri = env.MONGO_URI;
  if (!mongoUri) {
    console.error('MONGO_URI is not set. Aborting.');
    return 1;
  }

  log(
    options.apply ? 'mode: APPLY (writes)' : 'mode: DRY RUN (writes nothing)',
  );
  await mongoose.connect(mongoUri);
  try {
    const UserModel = (mongoose.models[User.name] ??
      mongoose.model(User.name, UserSchema)) as Model<User>;

    // Count in both modes, unconditionally, so the operator sees the blast radius
    // before committing and the APPLY log records what it was about to destroy.
    const total = await UserModel.countDocuments({});
    const carryingKey = await UserModel.countDocuments(
      identityDocumentFilter(),
    );
    const populated = await UserModel.countDocuments(
      populatedIdentityDocumentFilter(),
    );

    log(`user documents total: ${total}`);
    log(`carrying either key (including empty defaults): ${carryingKey}`);
    log(
      `⚠️  holding a REAL identity number — APPLY destroys these: ${populated}`,
    );

    if (!options.apply) {
      log(
        'dry run complete — nothing was written. Re-run with --apply to write.',
      );
      return 0;
    }

    if (carryingKey === 0) {
      log('nothing to purge — already clean.');
      return 0;
    }

    // `id_card` / `passport` are no longer schema paths. Default mongoose
    // strict strips them from `$unset`, so APPLY would report a match and
    // change nothing. See identity-document-mongoose-strict.spec.ts.
    const result = await UserModel.updateMany(
      identityDocumentFilter(),
      buildPurgeUpdate(),
      { strict: false },
    );
    log(
      `purged: matched=${result.matchedCount} modified=${result.modifiedCount}`,
    );

    const remaining = await UserModel.countDocuments(identityDocumentFilter());
    log(`remaining documents carrying either key: ${remaining}`);
    return 0;
  } finally {
    await mongoose.disconnect();
  }
}

async function main() {
  const code = await runPurgeIdentityDocumentFieldsCli(
    process.argv.slice(2),
    process.env,
  );
  if (code !== 0) process.exit(code);
}

// Guard so the exported helpers can be unit-tested without connecting to Mongo.
if (require.main === module) {
  main().catch((error) => {
    console.error('[purge-identity-document-fields] failed', error);
    process.exit(1);
  });
}
