/**
 * Applies the SQL files in `src/data-access/postgres/migrations` to the
 * Postgres named by POSTGRES_URL, and records each one (#6408 PR C, decided on
 * #6529). Prisma Migrate is not used: this runner is how a schema reaches a
 * database.
 *
 * Dry run is the default. It lists each file as `applied`, `pending` or
 * `changed` and changes nothing: no table, not even the record table
 * (`schema_migrations`). A file that was applied and has changed since is
 * refused, and so is a run where one has. Run it twice and the second run does
 * nothing.
 *
 * It reads POSTGRES_URL through the app's own checks, so a production run is
 * refused unless POSTGRES_PRODUCTION_ENABLED=1. It needs no DATA_STORE. It
 * works in the `public` schema and prints the target as <host>/<database>,
 * never the URL. Use the direct address of the database, not a transaction
 * pooler: the run holds a session advisory lock.
 *
 * `--verify` is the read-only check (#9080): it connects with
 * POSTGRES_VERIFY_URL only (a login that may read `schema_migrations` and
 * nothing more), prints the schema head the files expect beside the one the
 * database records, and exits 1 on any drift. It never applies.
 *
 * Run (local):
 *   npm run pg:migrate:dry -w gogocash-api
 *   npm run pg:migrate:verify -w gogocash-api
 *   npm run pg:migrate -w gogocash-api -- \
 *     --apply \
 *     --confirm-target=<host>/<database>
 *
 * Run (the runtime image has no npm), from /app/apps/api:
 *   node -r ./scripts/register-swc-runtime.cjs scripts/postgres-migrate.ts
 *   node -r ./scripts/register-swc-runtime.cjs scripts/postgres-migrate.ts \
 *     --apply --confirm-target=<host>/<database>
 */
import 'dotenv/config';
import { runPostgresMigrateCli } from '../src/data-access/postgres/migrate-cli';

void runPostgresMigrateCli({
  argv: process.argv.slice(2),
  env: process.env,
}).then(
  (code) => {
    process.exitCode = code;
  },
  () => {
    // The command prints its own failures. This is the last resort, and it
    // names nothing: an unexpected error could hold the connection string.
    console.error('the migration run failed');
    process.exitCode = 1;
  },
);
