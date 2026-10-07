import { createHash } from 'node:crypto';

import {
  MERCHANT_ORDER_CLAIMS_COLLECTION,
  merchantOrderClaim,
} from './merchant-order-claim';
import { anomalousApprovedConversionStatusMongoMatch } from 'src/common/conversion-status';

type ConversionRow = Record<string, unknown> & { _id?: unknown };
type ClaimRow = {
  _id?: unknown;
  canonical_identity?: unknown;
};

type Cursor<T> = { toArray(): Promise<T[]> };
type MigrationCollection<T> = {
  find(
    filter: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Cursor<T>;
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: Record<string, unknown>,
  ): Promise<unknown>;
};

export type MerchantOrderClaimMigrationDatabase = {
  collection(name: string): MigrationCollection<ConversionRow | ClaimRow>;
};

type ExpectedClaim = ReturnType<typeof merchantOrderClaim> & {
  conversionIds: string[];
};

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function expectedClaims(
  database: MerchantOrderClaimMigrationDatabase,
): Promise<ExpectedClaim[]> {
  // This one-time offline audit must be at least as tolerant as every
  // customer-money read. Historical rows contain padded/mixed-case Paid and
  // Approved values; omitting one could falsely attest readiness and let a new
  // manual conversion claim the same merchant/order.
  const payableStatuses = anomalousApprovedConversionStatusMongoMatch();
  // #3093: Shopee/Trip order identity is not always on adv_sub2. Pull any row
  // that could resolve a claim under the current resolver; merchantOrderClaim
  // still drops synthetic rewards and unknown identities.
  const conversions = (await database
    .collection('conversions')
    .find(
      {
        conversion_status: {
          $in: [/^\s*pending\s*$/i, ...payableStatuses.$in],
        },
        merchant_id: { $type: 'number', $gt: 0 },
        $or: [
          { adv_sub1: { $type: 'string', $ne: '' } },
          { adv_sub2: { $type: 'string', $ne: '' } },
          { adv_sub3: { $type: 'string', $ne: '' } },
          { adv_sub4: { $type: 'string', $ne: '' } },
          { adv_sub5: { $type: 'string', $ne: '' } },
        ],
      },
      {
        projection: {
          _id: 1,
          source: 1,
          provider_account: 1,
          provider_conversion_id: 1,
          conversion_id: 1,
          merchant_id: 1,
          adv_sub1: 1,
          adv_sub2: 1,
          adv_sub3: 1,
          adv_sub4: 1,
          adv_sub5: 1,
          offer_name: 1,
          quest_synthetic_reward: 1,
          reward_idempotency_key: 1,
          quest_payout_key: 1,
        },
      },
    )
    .toArray()) as ConversionRow[];

  const grouped = new Map<string, ExpectedClaim>();
  for (const conversion of conversions) {
    const claim = merchantOrderClaim(conversion);
    if (!claim) continue;
    const prior = grouped.get(claim.claimId);
    if (prior && prior.canonicalIdentity !== claim.canonicalIdentity) {
      prior.conversionIds.push(String(conversion._id ?? ''));
      // Preserve both owners in a deterministic synthetic marker; the audit
      // below treats it as a conflict without exposing the raw order id.
      prior.canonicalIdentity = [
        prior.canonicalIdentity,
        claim.canonicalIdentity,
      ]
        .sort()
        .join('\0conflict\0');
      continue;
    }
    if (prior) {
      prior.conversionIds.push(String(conversion._id ?? ''));
      continue;
    }
    grouped.set(claim.claimId, {
      ...claim,
      conversionIds: [String(conversion._id ?? '')],
    });
  }
  return [...grouped.values()].sort((left, right) =>
    left.claimId.localeCompare(right.claimId),
  );
}

export async function migrateMerchantOrderClaims(
  database: MerchantOrderClaimMigrationDatabase,
  options: { apply: boolean },
) {
  const expected = await expectedClaims(database);
  const claimIds = expected.map((claim) => claim.claimId);
  const existing = claimIds.length
    ? ((await database
        .collection(MERCHANT_ORDER_CLAIMS_COLLECTION)
        .find({ _id: { $in: claimIds } })
        .toArray()) as ClaimRow[])
    : [];
  const existingById = new Map(
    existing.map((claim) => [
      String(claim._id ?? ''),
      String(claim.canonical_identity ?? ''),
    ]),
  );

  const conflicts = expected.flatMap((claim) => {
    const owners = claim.canonicalIdentity.split('\0conflict\0');
    const existingOwner = existingById.get(claim.claimId);
    if (
      owners.length === 1 &&
      (!existingOwner || existingOwner === claim.canonicalIdentity)
    ) {
      return [];
    }
    return [
      {
        claimHash: hash(claim.claimId),
        ownerHashes: [...new Set([...owners, existingOwner ?? ''])]
          .filter(Boolean)
          .map(hash)
          .sort(),
        conversionIds: claim.conversionIds.filter(Boolean).sort(),
      },
    ];
  });
  const missing = expected.filter((claim) => !existingById.has(claim.claimId));

  if (options.apply && conflicts.length > 0) {
    throw new Error(
      `${conflicts.length} normalized merchant order claim conflict(s) require manual adjudication; no claims were changed.`,
    );
  }

  if (options.apply) {
    const claims = database.collection(MERCHANT_ORDER_CLAIMS_COLLECTION);
    for (const claim of missing) {
      await claims.updateOne(
        { _id: claim.claimId },
        {
          $setOnInsert: {
            _id: claim.claimId,
            canonical_identity: claim.canonicalIdentity,
            merchant_id: claim.merchantId,
            created_at: new Date(),
            backfilled_at: new Date(),
          },
        },
        { upsert: true },
      );
    }
    const verified = (await claims
      .find({ _id: { $in: claimIds } })
      .toArray()) as ClaimRow[];
    const verifiedById = new Map(
      verified.map((claim) => [
        String(claim._id ?? ''),
        String(claim.canonical_identity ?? ''),
      ]),
    );
    for (const claim of expected) {
      if (verifiedById.get(claim.claimId) !== claim.canonicalIdentity) {
        throw new Error(
          'Merchant order claim backfill could not be verified after apply.',
        );
      }
    }
  }

  return {
    applied: options.apply,
    ready: conflicts.length === 0 && (options.apply || missing.length === 0),
    applicableConversions: expected.reduce(
      (count, claim) => count + claim.conversionIds.length,
      0,
    ),
    canonicalClaims: expected.length,
    existingClaims: options.apply
      ? expected.length
      : expected.length - missing.length,
    missingClaims: options.apply ? 0 : missing.length,
    conflicts,
  };
}
