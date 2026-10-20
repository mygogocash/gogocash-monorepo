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

import { MERCHANT_ORDER_CLAIMS_COLLECTION } from '../src/quest-task-engine/merchant-order-claim';
import {
  MERCHANT_ORDER_IDENTITY_CONFLICT,
  runMerchantOrderQuarantineRepair,
  type MerchantOrderQuarantineRow,
} from '../src/quest-task-engine/repair-merchant-order-quarantine';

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

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');
  const target = sanitizedTarget(uri);
  const apply =
    process.argv.includes('--apply') &&
    process.argv.includes('--confirm') &&
    !process.argv.includes('--dry-run');
  if (apply && argument('confirm-target') !== target) {
    throw new Error(`Apply requires --confirm-target=${target}.`);
  }
  const limit = parseLimit();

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

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
