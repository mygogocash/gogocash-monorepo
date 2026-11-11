import mongoose from 'mongoose';
import { createHash } from 'node:crypto';

import {
  LINE_ITEM_MERCHANT_IDS,
  MERCHANT_ORDER_ADV_SUB_FIELDS,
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

export type MerchantOrderClaimMigrationOptions = {
  apply: boolean;
  /**
   * #4952 — backfill only Lotus's TH / Shein SEA / Big C (TH) line claims
   * (`adv_sub2_line`). Dry-run is the default; apply still needs the CLI
   * confirm flags. Use this before task-v2 or a named Involve account goes
   * live for those programmes.
   */
  lineItemProgrammesOnly?: boolean;
};

type ExpectedClaim = ReturnType<typeof merchantOrderClaim> & {
  conversionIds: string[];
};

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

async function expectedClaims(
  database: MerchantOrderClaimMigrationDatabase,
  options: { lineItemProgrammesOnly: boolean },
): Promise<ExpectedClaim[]> {
  // This one-time offline audit must be at least as tolerant as every
  // customer-money read. Historical rows contain padded/mixed-case Paid and
  // Approved values; omitting one could falsely attest readiness and let a new
  // manual conversion claim the same merchant/order.
  const payableStatuses = anomalousApprovedConversionStatusMongoMatch();
  const filter: Record<string, unknown> = {
    conversion_status: mongoose.trusted({
      $in: [/^\s*pending\s*$/i, ...payableStatuses.$in],
    }),
    // #3093: the order is not always in adv_sub2 (Shopee keeps it in
    // adv_sub1, Trip.com in whichever field holds the booking id). Read
    // every row that could resolve a claim; merchantOrderClaim still
    // drops synthetic rewards and rows with no real order number.
    $or: MERCHANT_ORDER_ADV_SUB_FIELDS.map((field) => ({
      [field]: mongoose.trusted({ $type: 'string', $ne: '' }),
    })),
  };
  if (options.lineItemProgrammesOnly) {
    filter.merchant_id = mongoose.trusted({ $in: [...LINE_ITEM_MERCHANT_IDS] });
  }
  const conversions = (await database
    .collection('conversions')
    .find(filter, {
      projection: {
        _id: 1,
        source: 1,
        provider_account: 1,
        provider_conversion_id: 1,
        conversion_id: 1,
        merchant_id: 1,
        ...Object.fromEntries(
          MERCHANT_ORDER_ADV_SUB_FIELDS.map((field) => [field, 1]),
        ),
        offer_name: 1,
        quest_synthetic_reward: 1,
        reward_idempotency_key: 1,
        quest_payout_key: 1,
      },
    })
    .toArray()) as ConversionRow[];

  const grouped = new Map<string, ExpectedClaim>();
  for (const conversion of conversions) {
    const claim = merchantOrderClaim(conversion);
    if (!claim) continue;
    // Scoped backfill writes only line claims for the three programmes. A
    // row of those merchants that falls back to a whole-order claim (no
    // product and no conversion id) stays out of this pass.
    if (options.lineItemProgrammesOnly && claim.strategy !== 'adv_sub2_line') {
      continue;
    }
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
  options: MerchantOrderClaimMigrationOptions,
) {
  const lineItemProgrammesOnly = options.lineItemProgrammesOnly === true;
  const expected = await expectedClaims(database, { lineItemProgrammesOnly });
  const claimIds = expected.map((claim) => claim.claimId);
  const existing = claimIds.length
    ? ((await database
        .collection(MERCHANT_ORDER_CLAIMS_COLLECTION)
        .find({ _id: mongoose.trusted({ $in: claimIds }) })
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
      .find({ _id: mongoose.trusted({ $in: claimIds }) })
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
    scope: lineItemProgrammesOnly ? 'line_item_programmes' : 'all',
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
