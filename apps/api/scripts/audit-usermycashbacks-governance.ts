/**
 * READ-ONLY audit (#2229): usermycashbacks legacy population & credential audit.
 *
 * Inspects:
 * 1. Total records in `usermycashbacks`.
 * 2. Active linked accounts in `users` (mycashback_linked_ids).
 * 3. Distribution of `withdrawalPassword` formats (bcrypt, hash, plain, null)
 *    WITHOUT ever logging or exporting credential values.
 * 4. Balance holding distribution (how many hold nonzero balances vs empty).
 * 5. Historical timestamps (newest vs oldest activity).
 *
 * Run:
 *   npm run audit:usermycashbacks-governance
 *   npm run audit:usermycashbacks-governance -- --json
 */

import 'dotenv/config';
import mongoose from 'mongoose';

export interface MyCashbackGovernanceSummary {
  totalRecords: number;
  totalLinkedAccounts: number;
  unlinkedRecords: number;
  withdrawalPasswordDistribution: {
    nullOrEmpty: number;
    bcryptHash: number;
    shaOrMd5: number;
    otherString: number;
  };
  balanceDistribution: {
    positiveBalanceCount: number;
    zeroOrEmptyBalanceCount: number;
  };
  timestamps: {
    oldestCreatedAt?: Date | null;
    newestCreatedAt?: Date | null;
    oldestUpdatedAt?: Date | null;
    newestUpdatedAt?: Date | null;
  };
}

export async function runMyCashbackGovernanceAudit(
  db: mongoose.mongo.Db,
): Promise<MyCashbackGovernanceSummary> {
  const collection = db.collection('usermycashbacks');
  const usersCollection = db.collection('users');

  const totalRecords = await collection.countDocuments();

  // Find all active links
  const linkedAgg = await usersCollection
    .aggregate([
      { $match: { mycashback_linked_ids: { $exists: true, $ne: [] } } },
      { $unwind: '$mycashback_linked_ids' },
      { $group: { _id: null, count: { $sum: 1 } } },
    ])
    .toArray();
  const totalLinkedAccounts = linkedAgg[0]?.count ?? 0;
  const unlinkedRecords = Math.max(0, totalRecords - totalLinkedAccounts);

  // Credential format audit: sample patterns without pulling passwords into memory
  const nullOrEmpty = await collection.countDocuments({
    $or: [
      { withdrawalPassword: { $exists: false } },
      { withdrawalPassword: null },
      { withdrawalPassword: '' },
    ],
  });

  const bcryptHash = await collection.countDocuments({
    withdrawalPassword: { $regex: '^\\$2[aby]\\$' },
  });

  const shaOrMd5 = await collection.countDocuments({
    withdrawalPassword: {
      $regex: '^[a-fA-F0-9]{32,64}$',
    },
  });

  const otherString = Math.max(
    0,
    totalRecords - nullOrEmpty - bcryptHash - shaOrMd5,
  );

  // Balance distribution
  const positiveBalanceCount = await collection.countDocuments({
    'balance.amount': { $gt: 0 },
  });
  const zeroOrEmptyBalanceCount = Math.max(
    0,
    totalRecords - positiveBalanceCount,
  );

  // Timestamp bounds
  const newestCreated = await collection
    .find({}, { projection: { createdAt: 1 } })
    .sort({ createdAt: -1 })
    .limit(1)
    .toArray();
  const oldestCreated = await collection
    .find({}, { projection: { createdAt: 1 } })
    .sort({ createdAt: 1 })
    .limit(1)
    .toArray();

  const newestUpdated = await collection
    .find({}, { projection: { updatedAt: 1 } })
    .sort({ updatedAt: -1 })
    .limit(1)
    .toArray();
  const oldestUpdated = await collection
    .find({}, { projection: { updatedAt: 1 } })
    .sort({ updatedAt: 1 })
    .limit(1)
    .toArray();

  return {
    totalRecords,
    totalLinkedAccounts,
    unlinkedRecords,
    withdrawalPasswordDistribution: {
      nullOrEmpty,
      bcryptHash,
      shaOrMd5,
      otherString,
    },
    balanceDistribution: {
      positiveBalanceCount,
      zeroOrEmptyBalanceCount,
    },
    timestamps: {
      oldestCreatedAt: oldestCreated[0]?.createdAt ?? null,
      newestCreatedAt: newestCreated[0]?.createdAt ?? null,
      oldestUpdatedAt: oldestUpdated[0]?.updatedAt ?? null,
      newestUpdatedAt: newestUpdated[0]?.updatedAt ?? null,
    },
  };
}

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required to run the governance audit.');
    process.exit(1);
  }

  const conn = await mongoose.createConnection(uri).asPromise();
  try {
    const summary = await runMyCashbackGovernanceAudit(conn.db!);
    if (process.argv.includes('--json')) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      console.log('\n=== usermycashbacks Governance Audit (#2229) ===\n');
      console.log(
        `Total Records in Collection:      ${summary.totalRecords.toLocaleString()}`,
      );
      console.log(
        `Active Linked Accounts in Users:  ${summary.totalLinkedAccounts.toLocaleString()}`,
      );
      console.log(
        `Unlinked Legacy Records:          ${summary.unlinkedRecords.toLocaleString()}\n`,
      );
      console.log('--- Withdrawal Password Posture ---');
      console.log(
        `Null / Empty / Unset:             ${summary.withdrawalPasswordDistribution.nullOrEmpty.toLocaleString()}`,
      );
      console.log(
        `Bcrypt Hash ($2a/$2b):            ${summary.withdrawalPasswordDistribution.bcryptHash.toLocaleString()}`,
      );
      console.log(
        `SHA / MD5 Hex String:             ${summary.withdrawalPasswordDistribution.shaOrMd5.toLocaleString()}`,
      );
      console.log(
        `Other Format / Plaintext:         ${summary.withdrawalPasswordDistribution.otherString.toLocaleString()}\n`,
      );
      console.log('--- Balance Posture ---');
      console.log(
        `Positive Balance (> 0):           ${summary.balanceDistribution.positiveBalanceCount.toLocaleString()}`,
      );
      console.log(
        `Zero / Empty Balance:             ${summary.balanceDistribution.zeroOrEmptyBalanceCount.toLocaleString()}\n`,
      );
      console.log('--- Timestamps ---');
      console.log(
        `Created Range:                    ${summary.timestamps.oldestCreatedAt?.toISOString() ?? 'N/A'} .. ${summary.timestamps.newestCreatedAt?.toISOString() ?? 'N/A'}`,
      );
      console.log(
        `Updated Range:                    ${summary.timestamps.oldestUpdatedAt?.toISOString() ?? 'N/A'} .. ${summary.timestamps.newestUpdatedAt?.toISOString() ?? 'N/A'}\n`,
      );
    }
  } finally {
    await conn.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Audit failed:', err);
    process.exit(1);
  });
}
