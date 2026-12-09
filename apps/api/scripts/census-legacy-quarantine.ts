/**
 * #4157: READ-ONLY census of the rows held as `activation_receipt_unresolved`
 * (src/involve/legacy-quarantine-census.ts). It writes nothing and prints
 * counts only: no tag, phone digit or id. Queries use the shared read-only
 * facade (a projected `find` and a 120 s limit per query).
 *
 * The facade asks for `secondaryPreferred`, which does not keep the load off
 * the primary: on a single-node database, or when no secondary is up, every
 * read goes to the primary. The Railway Mongo runbook
 * (docs/railway-mongo-replica-set.md) describes single-node replica sets,
 * which have no secondary, so expect every read there: one cursor over every
 * held row and, for each 1000 tags, an indexed lookup on `usermycashbacks`
 * and, when an account matched, one on `users`. The load is bounded, so the
 * real safeguards are the run conditions below: the gate machine, and away
 * from the 03:30 ICT re-read.
 *
 * The target must be typed back: without `--confirm-target` it prints the one
 * to use and connects to nothing. It never reads .env, so set MONGO_URI in the
 * command. Run it away from the 03:30 ICT re-read:
 *   MONGO_URI='<read-only uri naming its database>' \
 *     node -r ./scripts/register-swc-runtime.cjs scripts/census-legacy-quarantine.ts \
 *     --confirm-target=<hosts>/<database>
 */
import type { Pool } from 'pg';
import {
  HELD_FILTER,
  runLegacyQuarantineCensus,
  type CensusDb,
} from '../src/involve/legacy-quarantine-census';
import {
  describePostgresTarget,
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsDate,
  pgAsNumber,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';
import {
  ReadOnlyAuditUsageError,
  describeMongoTarget,
  parseReadOnlyAuditArgs,
  runReadOnlyAuditCli,
} from './read-only-audit-cli';

const FLAG = '--confirm-target=';
const USAGE = `Usage: node -r ./scripts/register-swc-runtime.cjs scripts/census-legacy-quarantine.ts ${FLAG}<hosts>/<database>
Read-only census for #4157; never writes. Needs MONGO_URI (or DATA_STORE=postgres + POSTGRES_URL) with a read-only user.`;

export function createLegacyQuarantineCensusPostgresDb(
  pool: Pool,
  schema?: string,
): CensusDb {
  const conversionsTable = pgScriptTable('conversions', schema);
  const mycashbacksTable = pgScriptTable('user_mycashbacks', schema);
  const mycashbackLinksTable = pgScriptTable('user_mycashback_links', schema);
  return {
    collection(name: string) {
      return {
        find(filter: Record<string, unknown>) {
          return {
            async toArray() {
              if (name === 'conversions') {
                const { rows } = await pool.query<{
                  aff_sub1: string | null;
                  raw: unknown;
                  datetime_conversion: unknown;
                  created_at: unknown;
                  payout: unknown;
                  currency: string | null;
                }>(
                  `SELECT aff_sub1, raw, datetime_conversion, created_at, payout, currency
                   FROM ${conversionsTable}
                   WHERE conversion_status = $1 AND flag_reason = $2`,
                  [HELD_FILTER.conversion_status, HELD_FILTER.flag_reason],
                );
                return rows.map((row) => ({
                  aff_sub1: row.aff_sub1,
                  raw: row.raw,
                  datetime_conversion: pgAsDate(row.datetime_conversion),
                  createdAt: pgAsDate(row.created_at),
                  payout: pgAsNumber(row.payout) ?? 0,
                  currency: row.currency,
                }));
              }
              if (name === 'usermycashbacks') {
                const buyerIds = (
                  (filter.buyerId as { $in?: unknown[] } | undefined)?.$in ?? []
                ).map(String);
                if (buyerIds.length === 0) return [];
                const { rows } = await pool.query<{
                  id: string;
                  buyer_id: string;
                }>(
                  `SELECT id, buyer_id
                   FROM ${mycashbacksTable}
                   WHERE buyer_id = ANY($1::text[])`,
                  [buyerIds],
                );
                return rows.map((row) => ({
                  _id: row.id,
                  buyerId: row.buyer_id,
                }));
              }
              if (name === 'users') {
                const accountIds = (
                  (
                    filter.mycashback_linked_ids as
                      { $in?: unknown[] } | undefined
                  )?.$in ?? []
                ).map(String);
                if (accountIds.length === 0) return [];
                const { rows } = await pool.query<{
                  user_id: string;
                  mycashback_id: string;
                }>(
                  `SELECT user_id, mycashback_id
                   FROM ${mycashbackLinksTable}
                   WHERE mycashback_id = ANY($1::text[])
                   ORDER BY user_id, array_index`,
                  [accountIds],
                );
                const byUser = new Map<string, string[]>();
                for (const row of rows) {
                  const list = byUser.get(row.user_id) ?? [];
                  list.push(row.mycashback_id);
                  byUser.set(row.user_id, list);
                }
                return [...byUser.values()].map((ids) => ({
                  mycashback_linked_ids: ids,
                }));
              }
              throw new Error(
                `Unsupported Postgres census collection: "${name}"`,
              );
            },
          };
        },
      };
    },
  };
}

export async function runLegacyQuarantineCensusPostgres(
  pool: Pool,
  schema?: string,
) {
  return runLegacyQuarantineCensus(
    createLegacyQuarantineCensusPostgresDb(pool, schema),
  );
}

export async function runCensusLegacyQuarantineCli(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const confirmed = argv
    .find((arg) => arg.startsWith(FLAG))
    ?.slice(FLAG.length)
    .trim();
  const filteredArgv = argv.filter((arg) => !arg.startsWith(FLAG));

  let usePostgres = false;
  try {
    usePostgres = isPostgresScriptStore(env);
  } catch (error) {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        env.POSTGRES_URL,
      ),
    );
    return 2;
  }

  if (!usePostgres) {
    let code = 0;
    const prevExit = process.exitCode;
    await runReadOnlyAuditCli({
      name: 'census-legacy-quarantine',
      argv: [...filteredArgv],
      usage: USAGE,
      validate: () => {
        const target = describeMongoTarget(env.MONGO_URI ?? '');
        if (!target?.database) {
          throw new ReadOnlyAuditUsageError(
            'MONGO_URI must be a mongodb URI that names its database.',
          );
        }
        const expected = `${target.hosts.join(',')}/${target.database}`;
        if (confirmed !== expected) {
          throw new ReadOnlyAuditUsageError(`Run with ${FLAG}${expected}.`);
        }
      },
      run: async (db) =>
        JSON.stringify(await runLegacyQuarantineCensus(db), null, 2),
    });
    if (typeof process.exitCode === 'number') {
      code = process.exitCode;
    }
    process.exitCode = prevExit;
    return code;
  }

  let parsed: ReturnType<typeof parseReadOnlyAuditArgs>;
  try {
    parsed = parseReadOnlyAuditArgs(filteredArgv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }

  const target = describePostgresTarget(env.POSTGRES_URL ?? '');
  if (!target) {
    console.error(
      'POSTGRES_URL must be a postgres:// URI that names its database.',
    );
    return 2;
  }
  if (confirmed !== target.label) {
    console.error(`Run with ${FLAG}${target.label}.`);
    return 2;
  }

  let opened: ReturnType<typeof openScriptPgPool>;
  try {
    opened = openScriptPgPool(env);
  } catch (error) {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        env.POSTGRES_URL,
      ),
    );
    return 2;
  }

  console.error(
    `census-legacy-quarantine: target ${opened.target.label} (read-only)`,
  );
  try {
    const report = await runLegacyQuarantineCensusPostgres(opened.pool);
    console.log(JSON.stringify(report, null, 2));
    return 0;
  } catch (error) {
    console.error(
      `census-legacy-quarantine failed: ${redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        opened.url,
      )}`,
    );
    return 1;
  } finally {
    await opened.pool.end().catch(() => undefined);
  }
}

if (require.main === module) {
  void runCensusLegacyQuarantineCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
