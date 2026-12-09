/**
 * #3114 slice 2 (D6): fills `payout_records` from the payouts that exist today
 * and reports parity between the source rows and the records.
 *
 * What counts as a payout: conversions whose offer name is
 * `reward_conversion_quest` (Create Reward and quest prizes) or
 * `referral_bonus_conversion`, or that carry `quest_synthetic_reward: true`;
 * and walletadjustments credits that carry a reward kind (giveaway, prize,
 * compensation). Wallet credits without a reward kind and all debits are
 * counted in the report, not recorded.
 *
 * Apply writes only `payout_records`. It inserts a record for each payout that
 * has none, and moves a record's `status` and `kind` to its source's (compare
 * and set). It never changes an amount, a member, a type or a date, and it never
 * deletes a record. It never writes `conversions` or `walletadjustments`.
 *
 * Run (a dry run is the DEFAULT and writes nothing):
 *   npm run sync:payout-records -w gogocash-api
 *   npm run sync:payout-records -w gogocash-api -- \
 *     --apply --confirm-target=<hosts>/<database>
 *
 * Flags: --apply, --dry-run (--dry-run wins if both are passed),
 * --confirm-target (required with --apply). Reads MONGO_URI from the
 * environment. A dry run after an apply must print parity: 'equal'.
 * parity: 'blocked' means a skipped payout the partner has not turned down could
 * not be recorded; skippedCountableRows lists its id and reason. parity:
 * 'different' means the records and the source do not match yet, including a
 * status or kind move still to make. A payout ingest holds (conversion_status
 * quarantined) is counted in quarantined and never inserted; a record already
 * written for it moves to quarantined by compare-and-set.
 *
 * Nothing reads `payout_records` until S2c. Two writers: this script and, behind
 * PAYOUT_RECORD_DUAL_WRITE_ENABLED, the payout write paths (#3114 S2b). This script
 * reads the records before the source rows, so a status the dual-write moved
 * meanwhile is never moved back.
 */
import 'dotenv/config';
import mongoose, { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgSql,
  pgTable,
  toPgExecutor,
} from '../src/data-access/postgres/pg-sql';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from '../src/withdraw/synthetic-payout-conversion';
import {
  parsePayoutSyncOptions,
  syncPayoutRecords,
  type PayoutSyncDb,
} from '../src/withdraw/payout-record-sync';
import {
  createScriptPgPool,
  describePgTarget,
  newPgHexId,
  normalizeHexId,
  pgUtcColumn,
  requireConfirmedPgTarget,
  resolveScriptDataStore,
} from './pg-script-client';

const log = (message: string) =>
  console.log(`[sync-payout-records] ${message}`);

function sanitizedMongoTarget(uri: string): {
  hosts: string;
  database: string | null;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

function parsePgTimestamp(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

export function createPostgresPayoutSyncDb(pool: Pool): PayoutSyncDb {
  const db = toPgExecutor(pool);
  const payoutRecordsTable = pgTable('payout_records');
  const conversionsTable = pgTable('conversions');
  const walletAdjustmentsTable = pgTable('wallet_adjustments');
  const payoutOfferNames = [...SYNTHETIC_PAYOUT_OFFER_NAMES];

  return {
    collection(name) {
      if (name === 'payout_records') {
        return {
          find(filter, options) {
            return {
              async toArray() {
                const gtId = (
                  filter.$and as Array<{ _id?: { $gt?: unknown } }> | undefined
                )?.find((c) => c._id?.$gt !== undefined)?._id?.$gt;
                const afterHex = gtId
                  ? normalizeHexId(String(gtId), '_id')
                  : null;
                const where = afterHex ? pgSql`id > ${afterHex}` : pgSql`TRUE`;
                const rows = await db.query<{
                  id: string;
                  record_type: string;
                  kind: string;
                  user_id: string;
                  amount: string;
                  currency: string;
                  status: string;
                  occurred_at: string;
                  origin_collection: string;
                  origin_id: string;
                  origin_key: string | null;
                  source_conversion_id: string | null;
                  first_synced_at: string;
                  last_synced_at: string;
                }>(pgSql`
                  SELECT
                    id,
                    record_type,
                    kind,
                    user_id,
                    amount::text AS amount,
                    currency,
                    status,
                    ${pgUtcColumn('occurred_at', 'occurred_at')},
                    origin_collection,
                    origin_id,
                    origin_key,
                    source_conversion_id,
                    ${pgUtcColumn('first_synced_at', 'first_synced_at')},
                    ${pgUtcColumn('last_synced_at', 'last_synced_at')}
                  FROM ${payoutRecordsTable}
                  WHERE ${where}
                  ORDER BY id COLLATE "C" ASC
                  LIMIT ${options.limit}
                `);
                return rows.map((row) => ({
                  _id: new Types.ObjectId(row.id),
                  record_type: row.record_type,
                  kind: row.kind,
                  user_id: new Types.ObjectId(row.user_id),
                  amount: Types.Decimal128.fromString(row.amount),
                  currency: row.currency,
                  status: row.status,
                  occurred_at: parsePgTimestamp(row.occurred_at),
                  origin_collection: row.origin_collection,
                  origin_id: new Types.ObjectId(row.origin_id),
                  ...(row.origin_key !== null
                    ? { origin_key: row.origin_key }
                    : {}),
                  ...(row.source_conversion_id !== null
                    ? { source_conversion_id: Number(row.source_conversion_id) }
                    : {}),
                  first_synced_at: parsePgTimestamp(row.first_synced_at),
                  last_synced_at: parsePgTimestamp(row.last_synced_at),
                }));
              },
            };
          },
          async updateOne(filter, update, options) {
            if (options?.upsert && update.$setOnInsert) {
              const doc = update.$setOnInsert as Record<string, unknown>;
              const id = newPgHexId();
              const inserted = await db.queryOne<{ id: string }>(pgSql`
                INSERT INTO ${payoutRecordsTable} (
                  id,
                  record_type,
                  kind,
                  user_id,
                  amount,
                  currency,
                  status,
                  occurred_at,
                  origin_collection,
                  origin_id,
                  origin_key,
                  source_conversion_id,
                  first_synced_at,
                  last_synced_at
                ) VALUES (
                  ${id},
                  ${String(doc.record_type)},
                  ${String(doc.kind)},
                  ${normalizeHexId(String(doc.user_id), 'user_id')},
                  ${String(doc.amount)}::numeric,
                  ${String(doc.currency)},
                  ${String(doc.status)},
                  ${(doc.occurred_at as Date).toISOString()}::timestamptz,
                  ${String(doc.origin_collection)},
                  ${normalizeHexId(String(doc.origin_id), 'origin_id')},
                  ${doc.origin_key !== undefined ? String(doc.origin_key) : null},
                  ${
                    doc.source_conversion_id !== undefined
                      ? String(doc.source_conversion_id)
                      : null
                  }::bigint,
                  ${(doc.first_synced_at as Date).toISOString()}::timestamptz,
                  ${(doc.last_synced_at as Date).toISOString()}::timestamptz
                )
                ON CONFLICT (origin_collection, origin_id) DO NOTHING
                RETURNING id
              `);
              return { upsertedCount: inserted ? 1 : 0, modifiedCount: 0 };
            }

            const set = update.$set as Record<string, unknown>;
            const originCollection = String(filter.origin_collection);
            const originId = normalizeHexId(
              String(filter.origin_id),
              'origin_id',
            );
            const lastSyncedAt = (set.last_synced_at as Date).toISOString();

            if (
              typeof filter.status === 'string' &&
              typeof set.status === 'string'
            ) {
              const modified = await db.execute(pgSql`
                UPDATE ${payoutRecordsTable}
                SET status = ${set.status},
                    last_synced_at = ${lastSyncedAt}::timestamptz
                WHERE origin_collection = ${originCollection}
                  AND origin_id = ${originId}
                  AND status = ${filter.status}
              `);
              return { modifiedCount: modified };
            }

            if (
              typeof filter.kind === 'string' &&
              typeof set.kind === 'string'
            ) {
              const modified = await db.execute(pgSql`
                UPDATE ${payoutRecordsTable}
                SET kind = ${set.kind},
                    last_synced_at = ${lastSyncedAt}::timestamptz
                WHERE origin_collection = ${originCollection}
                  AND origin_id = ${originId}
                  AND kind = ${filter.kind}
              `);
              return { modifiedCount: modified };
            }

            return { modifiedCount: 0 };
          },
          async createIndex(_keys, options) {
            return options.name;
          },
        };
      }

      if (name === 'conversions') {
        return {
          find(filter, options) {
            return {
              async toArray() {
                const gtId = (
                  filter.$and as Array<{ _id?: { $gt?: unknown } }> | undefined
                )?.find((c) => c._id?.$gt !== undefined)?._id?.$gt;
                const afterHex = gtId
                  ? normalizeHexId(String(gtId), '_id')
                  : null;
                const cursorClause = afterHex
                  ? pgSql`AND id > ${afterHex}`
                  : pgSql``;
                const rows = await db.query<{
                  id: string;
                  offer_name: string;
                  quest_synthetic_reward: boolean | null;
                  quest_payout_key: string | null;
                  provider_account: string | null;
                  reward_idempotency_key: string | null;
                  referral_bonus_payout_key: string | null;
                  referral_bonus_source_conversion_id: string | null;
                  user_id: string | null;
                  aff_sub1: string | null;
                  payout: string;
                  currency: string;
                  conversion_status: string;
                  datetime_conversion: string;
                  created_at: string | null;
                }>(pgSql`
                  SELECT
                    id,
                    offer_name,
                    quest_synthetic_reward,
                    quest_payout_key,
                    provider_account,
                    reward_idempotency_key,
                    referral_bonus_payout_key,
                    referral_bonus_source_conversion_id,
                    user_id,
                    aff_sub1,
                    payout::text AS payout,
                    currency,
                    conversion_status,
                    ${pgUtcColumn('datetime_conversion', 'datetime_conversion')},
                    ${pgUtcColumn('created_at', 'created_at')}
                  FROM ${conversionsTable}
                  WHERE (
                    offer_name = ANY(${payoutOfferNames}::text[])
                    OR quest_synthetic_reward IS TRUE
                  )
                  ${cursorClause}
                  ORDER BY id COLLATE "C" ASC
                  LIMIT ${options.limit}
                `);
                return rows.map((row) => ({
                  _id: new Types.ObjectId(row.id),
                  offer_name: row.offer_name,
                  ...(row.quest_synthetic_reward !== null
                    ? { quest_synthetic_reward: row.quest_synthetic_reward }
                    : {}),
                  ...(row.quest_payout_key !== null
                    ? { quest_payout_key: row.quest_payout_key }
                    : {}),
                  ...(row.provider_account !== null
                    ? { provider_account: row.provider_account }
                    : {}),
                  ...(row.reward_idempotency_key !== null
                    ? { reward_idempotency_key: row.reward_idempotency_key }
                    : {}),
                  ...(row.referral_bonus_payout_key !== null
                    ? {
                        referral_bonus_payout_key:
                          row.referral_bonus_payout_key,
                      }
                    : {}),
                  ...(row.referral_bonus_source_conversion_id !== null
                    ? {
                        referral_bonus_source_conversion_id: Number(
                          row.referral_bonus_source_conversion_id,
                        ),
                      }
                    : {}),
                  ...(row.user_id !== null
                    ? { user_id: new Types.ObjectId(row.user_id) }
                    : {}),
                  ...(row.aff_sub1 !== null ? { aff_sub1: row.aff_sub1 } : {}),
                  payout: Number(row.payout),
                  currency: row.currency,
                  conversion_status: row.conversion_status,
                  datetime_conversion: parsePgTimestamp(
                    row.datetime_conversion,
                  ),
                  ...(row.created_at !== null
                    ? { createdAt: parsePgTimestamp(row.created_at) }
                    : {}),
                }));
              },
            };
          },
          async updateOne() {
            throw new Error('conversions is read-only during payout sync.');
          },
          async createIndex(_keys, options) {
            return options.name;
          },
        };
      }

      if (name === 'walletadjustments') {
        return {
          find(filter, options) {
            return {
              async toArray() {
                const gtId = (
                  filter.$and as Array<{ _id?: { $gt?: unknown } }> | undefined
                )?.find((c) => c._id?.$gt !== undefined)?._id?.$gt;
                const afterHex = gtId
                  ? normalizeHexId(String(gtId), '_id')
                  : null;
                const where = afterHex ? pgSql`id > ${afterHex}` : pgSql`TRUE`;
                const rows = await db.query<{
                  id: string;
                  type: string;
                  reward_kind: string | null;
                  user_id: string;
                  amount: string;
                  currency: string;
                  created_at: string | null;
                }>(pgSql`
                  SELECT
                    id,
                    type,
                    reward_kind,
                    user_id,
                    amount::text AS amount,
                    currency,
                    ${pgUtcColumn('created_at', 'created_at')}
                  FROM ${walletAdjustmentsTable}
                  WHERE ${where}
                  ORDER BY id COLLATE "C" ASC
                  LIMIT ${options.limit}
                `);
                return rows.map((row) => ({
                  _id: new Types.ObjectId(row.id),
                  type: row.type,
                  ...(row.reward_kind !== null
                    ? { reward_kind: row.reward_kind }
                    : {}),
                  user_id: new Types.ObjectId(row.user_id),
                  amount: Number(row.amount),
                  currency: row.currency,
                  ...(row.created_at !== null
                    ? { createdAt: parsePgTimestamp(row.created_at) }
                    : {}),
                }));
              },
            };
          },
          async updateOne() {
            throw new Error(
              'wallet_adjustments is read-only during payout sync.',
            );
          },
          async createIndex(_keys, options) {
            return options.name;
          },
        };
      }

      throw new Error(`Unexpected collection ${name}`);
    },
  };
}

export async function runSyncPayoutRecordsCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  deps: { connectPg?: (uri: string) => Promise<Pool> } = {},
): Promise<{ exitCode: number; report: unknown }> {
  const options = parsePayoutSyncOptions(argv);
  const store = resolveScriptDataStore(env);

  if (store === 'postgres') {
    const uri = env.POSTGRES_URL?.trim();
    const target = options.apply
      ? requireConfirmedPgTarget(uri, options.confirmTarget ?? undefined)
      : describePgTarget(uri);
    log(
      options.apply
        ? 'mode: APPLY (writes payout_records only)'
        : 'mode: DRY RUN (writes nothing)',
    );
    const pool = deps.connectPg
      ? await deps.connectPg(uri!)
      : createScriptPgPool(uri!, {
          applicationName: 'sync-payout-records',
        });
    try {
      const report = await syncPayoutRecords(createPostgresPayoutSyncDb(pool), {
        apply: options.apply,
        now: new Date(),
      });
      const payload = { target: target.target, ...report };
      console.log(JSON.stringify(payload, null, 2));
      if (!options.apply) {
        log('dry run complete: nothing was written.');
      }
      const exitCode = options.apply && report.parity !== 'equal' ? 1 : 0;
      return { exitCode, report: payload };
    } finally {
      await pool.end().catch(() => undefined);
    }
  }

  const uri = env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');

  const target = sanitizedMongoTarget(uri);
  const expectedTarget = `${target.hosts}/${target.database ?? 'test'}`;
  if (options.apply) {
    if (!target.database) {
      throw new Error(
        'Apply requires MONGO_URI to include an explicit database name; an implicit MongoDB default is not safe.',
      );
    }
    if (options.confirmTarget !== expectedTarget) {
      throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
    }
  }

  log(
    options.apply
      ? 'mode: APPLY (writes payout_records only)'
      : 'mode: DRY RUN (writes nothing)',
  );
  await mongoose.connect(uri);
  try {
    const report = await syncPayoutRecords(
      mongoose.connection.db as unknown as PayoutSyncDb,
      { apply: options.apply, now: new Date() },
    );
    const payload = { target: expectedTarget, ...report };
    console.log(JSON.stringify(payload, null, 2));
    if (!options.apply) {
      log('dry run complete: nothing was written.');
    }
    const exitCode = options.apply && report.parity !== 'equal' ? 1 : 0;
    return { exitCode, report: payload };
  } finally {
    await mongoose.disconnect();
  }
}

async function main() {
  const { exitCode } = await runSyncPayoutRecordsCli(
    process.argv.slice(2),
    process.env,
  );
  process.exitCode = exitCode;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      `[sync-payout-records] ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  });
}
