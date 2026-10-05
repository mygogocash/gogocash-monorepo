/**
 * READ-ONLY 7-day histogram of live shadow payout-identifier rejections.
 *
 * Complements `audit-payout-identifier-validation.ts` (stored rows). This
 * one reads Mongo `withdraw_payout_identifier_rejections`, which the API
 * increments on shadow would-be rejects (#2065). Railway logs do not keep
 * a week of deploy lines.
 *
 * Opens no write path. NEVER prints an identifier value — field + reason
 * + count only.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run audit:payout-validation-shadow
 */

import 'dotenv/config';
import mongoose from 'mongoose';

import { PAYOUT_SHADOW_COLLECTION } from '../src/withdraw/payout-shadow-histogram.store';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

type ShadowDoc = {
  day: string;
  field: string;
  reason: string;
  count: number;
};

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exit(2);
  }

  const days = 7;
  const from = new Date(Date.now() - days * 24 * 60 * 60_000)
    .toISOString()
    .slice(0, 10);

  await mongoose.connect(
    uri,
    scriptMongoAppNameOption('audit-payout-validation-shadow'),
  );
  try {
    const rows = await mongoose.connection.db
      .collection<ShadowDoc>(PAYOUT_SHADOW_COLLECTION)
      .aggregate<{ _id: { field: string; reason: string }; count: number }>(
        [
          { $match: { day: { $gte: from } } },
          {
            $group: {
              _id: { field: '$field', reason: '$reason' },
              count: { $sum: '$count' },
            },
          },
          { $sort: { count: -1 } },
        ],
        { maxTimeMS: 10_000 },
      )
      .toArray();

    const by_reason: Record<string, number> = {};
    let total_rejected = 0;
    for (const row of rows) {
      total_rejected += row.count;
      by_reason[`${row._id.field}:${row._id.reason}`] = row.count;
    }

    console.log(
      JSON.stringify(
        {
          collection: PAYOUT_SHADOW_COLLECTION,
          from_day_utc: from,
          days,
          total_rejected,
          by_reason,
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'audit failed');
  process.exit(1);
});
