/**
 * READ-ONLY inventory of quarantined conversions whose partner (original)
 * status was approved / paid / pending (#3095).
 *
 * These are the rows customers used to see under Failed as "On hold" — our
 * attribution hold, not a store refusal. This script does NOT release money
 * and has no `--apply`.
 *
 * Buckets by `flag_reason` and programme (`offer_name`) so ops can triage:
 *   unmatched_attribution     — member id present, no Shop Now mint; Admin
 *                               Release exists (#1874).
 *   unattributed_manual_link  — no member id (pasted partner link); no
 *                               Release button; fix the tracking link first.
 *   other                     — other quarantine reasons on partner-approved
 *                               originals (rare; listed for completeness).
 *
 * PDPA: prints no member identifiers. Mongo `_id` is a masked suffix only.
 * `conversion_id` is printed in full (release / claim target, not a person).
 *
 * Usage (never against production from an agent):
 *   MONGO_URI='<read-only uri>' npm run inventory:quarantined-partner-approved
 */

import 'dotenv/config';
import mongoose from 'mongoose';

import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';
import { maskQuarantineRef } from '../src/involve/quarantine-evidence';

const QUARANTINE_STATUS = 'quarantined';
const PARTNER_APPROVED_ORIGINALS = ['approved', 'paid', 'pending'] as const;
const ATTRIBUTION_REASONS = [
  'unmatched_attribution',
  'unattributed_manual_link',
] as const;

type ReasonBucket =
  | (typeof ATTRIBUTION_REASONS)[number]
  | 'other_quarantine_reason';

function reasonBucket(flagReason: unknown): ReasonBucket {
  if (flagReason === 'unmatched_attribution') return 'unmatched_attribution';
  if (flagReason === 'unattributed_manual_link') {
    return 'unattributed_manual_link';
  }
  return 'other_quarantine_reason';
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exit(2);
  }

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('inventory-quarantined-partner-approved'),
  );
  try {
    const db = mongoose.connection.db;
    if (!db) {
      console.error('Mongo connection has no db.');
      process.exit(2);
    }
    const conversions = db.collection('conversions');

    const rows = await conversions
      .find(
        {
          conversion_status: QUARANTINE_STATUS,
          'raw.original_conversion_status': {
            $in: [...PARTNER_APPROVED_ORIGINALS],
          },
        },
        {
          projection: {
            _id: 1,
            conversion_id: 1,
            offer_id: 1,
            offer_name: 1,
            user_id: 1,
            payout: 1,
            currency: 1,
            flag_reason: 1,
            createdAt: 1,
            raw: 1,
          },
        },
      )
      .toArray();

    const byReason: Record<ReasonBucket, number> = {
      unmatched_attribution: 0,
      unattributed_manual_link: 0,
      other_quarantine_reason: 0,
    };
    const byOffer: Record<
      string,
      { count: number; payout_by_currency: Record<string, number> }
    > = {};
    const payoutByCurrency: Record<string, number> = {};
    const detail: Array<{
      ref: string;
      conversion_id: unknown;
      offer_id: unknown;
      offer_name: string | null;
      flag_reason: string | null;
      original_conversion_status: string | null;
      currency: string | null;
      quarantined_at: string | null;
      releasable_via_admin: boolean;
    }> = [];

    const memberRefs = new Set<string>();

    for (const row of rows) {
      const reason = reasonBucket(row.flag_reason);
      byReason[reason] += 1;
      const currency = (row.currency as string) ?? 'unknown';
      const payout = Number(row.payout) || 0;
      payoutByCurrency[currency] = (payoutByCurrency[currency] ?? 0) + payout;

      const offerKey = String(row.offer_name ?? row.offer_id ?? 'none');
      const offerBucket = byOffer[offerKey] ?? {
        count: 0,
        payout_by_currency: {},
      };
      offerBucket.count += 1;
      offerBucket.payout_by_currency[currency] =
        (offerBucket.payout_by_currency[currency] ?? 0) + payout;
      byOffer[offerKey] = offerBucket;

      const raw =
        row.raw && typeof row.raw === 'object' && !Array.isArray(row.raw)
          ? (row.raw as Record<string, unknown>)
          : {};
      const memberRef = maskQuarantineRef(row.user_id ?? row._id);
      memberRefs.add(memberRef);

      detail.push({
        ref: memberRef,
        conversion_id: row.conversion_id ?? null,
        offer_id: row.offer_id ?? null,
        offer_name: (row.offer_name as string) ?? null,
        flag_reason: (row.flag_reason as string) ?? null,
        original_conversion_status:
          typeof raw.original_conversion_status === 'string'
            ? raw.original_conversion_status
            : null,
        currency: (row.currency as string) ?? null,
        quarantined_at: row.createdAt
          ? new Date(row.createdAt as string).toISOString().slice(0, 10)
          : null,
        releasable_via_admin: reason === 'unmatched_attribution',
      });
    }

    console.log(
      JSON.stringify(
        {
          collection: 'conversions',
          status: QUARANTINE_STATUS,
          original_conversion_status_in: [...PARTNER_APPROVED_ORIGINALS],
          total: rows.length,
          distinct_member_refs: memberRefs.size,
          by_flag_reason: byReason,
          payout_by_currency: payoutByCurrency,
          by_offer: byOffer,
          rows: detail,
          note:
            'READ-ONLY inventory — nothing was released. unmatched_attribution ' +
            'rows may use Admin → Held → Release (#1874). unattributed_manual_link ' +
            'needs a tracking-link fix first. See docs/runbooks/quarantined-partner-approved-holds.md.',
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
