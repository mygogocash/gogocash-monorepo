/**
 * #3093 — report on (and, with apply, tidy) `quest_conversion_quarantine`
 * rows the old merchant-order fence parked as
 * `merchant_order_identity_conflict`. Dry-run is the default.
 *
 * It never moves money and never re-ingests a parked payload. Run it AFTER the
 * fence fix is deployed and the partner re-read has run (see
 * docs/merchant-order-identity-repair-runbook.md). Apply only marks rows
 * `resolved` whose conversion the partner has since settled; it writes nothing
 * else.
 *
 * Usage (from apps/api):
 *   MONGO_URI='<uri>' npm run repair:merchant-order-quarantine
 *   MONGO_URI='<uri>' npm run repair:merchant-order-quarantine -- \
 *     --apply --confirm --confirm-target=<hosts>/<db>
 *
 * `--dry-run` always wins over `--apply`. Do not run apply against
 * production from an agent; production apply needs founder approval.
 */
import 'dotenv/config';
import { MongoClient, ObjectId } from 'mongodb';
import type { Pool } from 'pg';

import { MERCHANT_ORDER_CLAIMS_COLLECTION } from '../src/quest-task-engine/merchant-order-claim';
import {
  MERCHANT_ORDER_IDENTITY_CONFLICT,
  runMerchantOrderQuarantineRepair,
  type MerchantOrderQuarantineRow,
} from '../src/quest-task-engine/repair-merchant-order-quarantine';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsNumber,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';

const QUARANTINE_COLLECTION = 'quest_conversion_quarantine';
const DEFAULT_LIMIT = 5000;

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function sanitizedTarget(uri: string): string {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match || !match[2]?.trim()) {
    throw new Error('MONGO_URI must contain an explicit database name.');
  }
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  return `${hosts}/${decodeURIComponent(match[2]).trim()}`;
}

function parseLimit(): number {
  const raw = argument('limit');
  if (!raw) return DEFAULT_LIMIT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > DEFAULT_LIMIT) {
    throw new Error(`--limit must be between 1 and ${DEFAULT_LIMIT}.`);
  }
  return parsed;
}

function buildPostgresConversionWhere(filter: Record<string, unknown>): {
  sql: string;
  params: unknown[];
} {
  const clauses: string[] = [];
  const params: unknown[] = [];

  const pushScalarClause = (col: string, val: unknown): string => {
    if (
      val &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      '$exists' in val &&
      (val as { $exists?: unknown }).$exists === false
    ) {
      return `"${col}" IS NULL`;
    }
    if (
      val &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      '$regex' in val
    ) {
      const regex = String((val as { $regex?: unknown }).$regex ?? '');
      if (regex.startsWith('^')) {
        params.push(`${regex.slice(1)}%`);
        return `"${col}" LIKE $${params.length}`;
      }
      params.push(regex);
      return `"${col}" ~ $${params.length}`;
    }
    if (val === null) {
      return `"${col}" IS NULL`;
    }
    params.push(val);
    return `"${col}" = $${params.length}`;
  };

  const allowedCols = new Set([
    'source',
    'provider_account',
    'provider_conversion_id',
    'conversion_id',
    'merchant_id',
    'adv_sub1',
    'adv_sub2',
    'adv_sub3',
    'adv_sub4',
    'adv_sub5',
  ]);

  for (const [key, value] of Object.entries(filter)) {
    if (key === '$or' && Array.isArray(value)) {
      const subClauses: string[] = [];
      for (const branch of value) {
        if (!branch || typeof branch !== 'object') continue;
        const inner: string[] = [];
        for (const [bKey, bVal] of Object.entries(
          branch as Record<string, unknown>,
        )) {
          if (!allowedCols.has(bKey)) {
            throw new Error(
              `Unsupported Postgres conversion filter field "$or.${bKey}"`,
            );
          }
          inner.push(pushScalarClause(bKey, bVal));
        }
        if (inner.length > 0) subClauses.push(`(${inner.join(' AND ')})`);
      }
      if (subClauses.length > 0) clauses.push(`(${subClauses.join(' OR ')})`);
      continue;
    }
    if (!allowedCols.has(key)) {
      throw new Error(`Unsupported Postgres conversion filter field "${key}"`);
    }
    clauses.push(pushScalarClause(key, value));
  }

  return {
    sql: clauses.length > 0 ? clauses.join(' AND ') : 'TRUE',
    params,
  };
}

export async function runMerchantOrderQuarantineRepairPostgres(
  pool: Pool,
  options: { apply: boolean; limit?: number; now?: Date },
  schema?: string,
) {
  const limit = options.limit ?? DEFAULT_LIMIT;
  const quarantineTable = pgScriptTable(QUARANTINE_COLLECTION, schema);
  const conversionsTable = pgScriptTable('conversions', schema);
  const claimsTable = pgScriptTable(MERCHANT_ORDER_CLAIMS_COLLECTION, schema);

  const { rows: quarantineRows } = await pool.query<{
    id: string;
    status: string;
    reason: string;
    source: string;
    provider_account: string;
    provider_conversion_id: string;
    payload: Record<string, unknown>;
  }>(
    `SELECT id, status, reason, source, provider_account, provider_conversion_id, payload
     FROM ${quarantineTable}
     WHERE status = 'pending' AND reason = $1
     ORDER BY id ASC
     LIMIT $2`,
    [MERCHANT_ORDER_IDENTITY_CONFLICT, limit],
  );

  const rows: MerchantOrderQuarantineRow[] = quarantineRows.map((row) => ({
    _id: row.id,
    status: row.status,
    reason: row.reason,
    source: row.source,
    provider_account: row.provider_account,
    provider_conversion_id: row.provider_conversion_id,
    payload: row.payload,
  }));

  const report = await runMerchantOrderQuarantineRepair(
    rows,
    { apply: options.apply },
    {
      findOne: async (filter) => {
        const where = buildPostgresConversionWhere(filter);
        const { rows: found } = await pool.query<Record<string, unknown>>(
          `SELECT id, conversion_id, source, provider_account, provider_conversion_id,
                  conversion_status, lifecycle_transition_id, merchant_id, offer_id,
                  adv_sub1, adv_sub2, adv_sub3, adv_sub4, adv_sub5
           FROM ${conversionsTable}
           WHERE ${where.sql}
           LIMIT 1`,
          where.params,
        );
        const row = found[0];
        if (!row) return null;
        return {
          ...row,
          _id: row.id,
          conversion_id: pgAsNumber(row.conversion_id) ?? row.conversion_id,
          merchant_id: pgAsNumber(row.merchant_id) ?? row.merchant_id,
          offer_id: pgAsNumber(row.offer_id) ?? row.offer_id,
        };
      },
      claimOwner: async (claimId) => {
        const { rows: found } = await pool.query<{
          canonical_identity: string | null;
        }>(
          `SELECT canonical_identity FROM ${claimsTable} WHERE id = $1 LIMIT 1`,
          [claimId],
        );
        return typeof found[0]?.canonical_identity === 'string'
          ? found[0].canonical_identity
          : null;
      },
      markResolved: async (quarantineId, resolutionTransitionId) => {
        const id = String(quarantineId ?? '');
        if (!id) return false;
        const resolvedAt = options.now ?? new Date();
        const result = await pool.query(
          `UPDATE ${quarantineTable}
           SET status = 'resolved',
               resolved_at = $2,
               updated_at = $2,
               resolution_transition_id = COALESCE($3, resolution_transition_id)
           WHERE id = $1 AND status = 'pending' AND reason = $4`,
          [
            id,
            resolvedAt,
            resolutionTransitionId ?? null,
            MERCHANT_ORDER_IDENTITY_CONFLICT,
          ],
        );
        return (result.rowCount ?? 0) === 1;
      },
    },
  );

  return { rowsCount: rows.length, report };
}

async function main() {
  const apply =
    process.argv.includes('--apply') &&
    process.argv.includes('--confirm') &&
    !process.argv.includes('--dry-run');
  const limit = parseLimit();

  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    try {
      const target = opened.target.label;
      if (apply && argument('confirm-target') !== target) {
        throw new Error(`Apply requires --confirm-target=${target}.`);
      }
      const { rowsCount, report } =
        await runMerchantOrderQuarantineRepairPostgres(opened.pool, {
          apply,
          limit,
        });
      console.log(JSON.stringify({ target, limit, ...report }, null, 2));
      if (rowsCount === limit) {
        console.log(
          `Read the first ${limit} pending rows only. Run again after apply, or raise --limit.`,
        );
      }
      if (!apply) {
        console.log(
          'Dry-run only; nothing was written. Rows marked needs_partner_reread move only through the partner re-read. Apply marks the resolve rows resolved and changes nothing else.',
        );
      }
      return;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const target = sanitizedTarget(uri);
  if (apply && argument('confirm-target') !== target) {
    throw new Error(`Apply requires --confirm-target=${target}.`);
  }

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
    const quarantine = db.collection(QUARANTINE_COLLECTION);
    const conversions = db.collection('conversions');
    const claims = db.collection<{ _id: string; canonical_identity?: unknown }>(
      MERCHANT_ORDER_CLAIMS_COLLECTION,
    );

    const rows = (await quarantine
      .find({ status: 'pending', reason: MERCHANT_ORDER_IDENTITY_CONFLICT })
      .sort({ _id: 1 })
      .limit(limit)
      .toArray()) as unknown as MerchantOrderQuarantineRow[];

    const report = await runMerchantOrderQuarantineRepair(
      rows,
      { apply },
      {
        findOne: (filter) =>
          conversions.findOne(filter) as Promise<Record<
            string,
            unknown
          > | null>,
        claimOwner: async (claimId) => {
          const owner = await claims.findOne({ _id: claimId });
          return typeof owner?.canonical_identity === 'string'
            ? owner.canonical_identity
            : null;
        },
        markResolved: async (quarantineId, resolutionTransitionId) => {
          if (!(quarantineId instanceof ObjectId)) return false;
          const result = await quarantine.updateOne(
            {
              _id: quarantineId,
              status: 'pending',
              reason: MERCHANT_ORDER_IDENTITY_CONFLICT,
            },
            {
              $set: {
                status: 'resolved',
                resolved_at: new Date(),
                ...(resolutionTransitionId
                  ? { resolution_transition_id: resolutionTransitionId }
                  : {}),
              },
            },
          );
          return result.modifiedCount === 1;
        },
      },
    );

    console.log(JSON.stringify({ target, limit, ...report }, null, 2));
    if (rows.length === limit) {
      console.log(
        `Read the first ${limit} pending rows only. Run again after apply, or raise --limit.`,
      );
    }
    if (!apply) {
      console.log(
        'Dry-run only; nothing was written. Rows marked needs_partner_reread move only through the partner re-read. Apply marks the resolve rows resolved and changes nothing else.',
      );
    }
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        process.env.POSTGRES_URL,
      ),
    );
    process.exitCode = 1;
  });
}
