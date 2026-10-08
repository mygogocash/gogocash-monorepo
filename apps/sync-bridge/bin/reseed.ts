#!/usr/bin/env node
/**
 * Executable entry for the pre-flip re-seed runbook CLI (plan §7.3): drives
 * runReseedRunbook (src/reseed/runbook.ts). Beside flip and erasure-replay,
 * so it stays off src/main.ts.
 *
 *   node bin/reseed.ts --environment <preview|production>
 *     --operator <name> --archive-key <key>
 *     --old-target-fingerprint <16hex>
 *     [--apply --confirm-plan-digest <digest>]
 *
 * The new-target Postgres URL comes from SYNC_BRIDGE_FLIP_PG_URL only
 * (3016-FD-EXEC). Dry-run is the default. --apply needs a plan digest and
 * injected load/stream/verify hooks (this bin leaves them unset so apply
 * refuses with hooks-missing until a drill wires them). The Hyperdrive
 * switch stays PENDING. No secrets in output.
 */
import { reseedMain, type ReseedCliConfig, type ReseedCliPorts } from "../src/reseed/cli.ts";
import { createPgSqlClient } from "../src/sql/pg.ts";

const APP_NAME = "sync-bridge-reseed";

async function connect(config: ReseedCliConfig): Promise<ReseedCliPorts> {
  const sql = createPgSqlClient({
    connectionString: config.pg.url,
    applicationName: APP_NAME,
    max: 1,
  });
  return { sql, close: () => sql.end() };
}

/** The name only: a message could quote a value. */
function errorName(error: unknown): string {
  return error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name)
    ? error.name
    : "non-Error";
}

reseedMain(process.argv.slice(2), {
  env: process.env,
  stdout: process.stdout,
  stderr: process.stderr,
  connect,
  // Production apply of load/stream/verify is owned by migration-loader +
  // sync-bridge run; this entrypoint dry-runs the plan. Drills inject hooks
  // through reseedMain's deps (see test/reseed-cli.test.ts).
  buildHooks: async () => undefined,
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`reseed: unexpected ${errorName(error)}\n`);
    process.exitCode = 1;
  },
);
