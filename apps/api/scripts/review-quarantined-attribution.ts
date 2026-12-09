/**
 * READ-ONLY review pass for the `unmatched_attribution` quarantine backlog
 * (#1874, acceptance criterion 2: "a reviewed release path").
 *
 * This is the REVIEW half. It deliberately does not release anything, and
 * there is no `--apply`.
 *
 * WHY NO WRITE PATH HERE: `conversion_status` is not a free-standing field. It
 * feeds `QuestConversionLifecycleService`, which keeps quest scoring state and
 * its own `quest_conversion_quarantine` collection in step with the conversion
 * lifecycle. A direct `updateMany` off `quarantined` would bypass that fence
 * and leave quest state describing a conversion that no longer exists in that
 * status. Releasing must route through the lifecycle service; wiring that is a
 * money-path change that needs its owner, not a script.
 *
 * What this gives a reviewer: every quarantined row bucketed by the click
 * evidence its member actually has, so the release decision is made per
 * evidence class rather than in bulk.
 *
 *   same_offer              the member minted a deeplink for THIS offer.
 *                           Strongest case: attribution and click both exist.
 *   same_brand_other_offer  a deeplink for a sibling offer of the same brand.
 *                           Would indicate an offer-identity mismatch.
 *   other_brand_only        the member clicks out regularly, but never to this
 *                           brand. Consistent with the pre-#711 Xtra path,
 *                           which wrote no mint record at all.
 *   no_deeplink             no recorded click-out for any brand. Weakest
 *                           evidence; a materially different class from the
 *                           rows above and worth deciding separately.
 *
 * A measured run on 2026-08-17 returned 3 / 0 / 45 / 12. The empty
 * `same_brand_other_offer` bucket falsified the offer-identity-mismatch
 * theory: if the match key were wrong, those rows would land there.
 *
 * Note what this CANNOT settle. Absence of a deeplink is expected for a
 * legitimate pre-#711 Xtra purchase, so it is not evidence of forgery — and by
 * the same token this data cannot separate a legitimate Xtra purchase from a
 * forged postback. That needs click-path or provider-side evidence.
 *
 * PDPA: prints no member identifiers. Mongo `_id` appears as a masked suffix
 * only. `conversion_id` IS printed in full — it identifies the conversion, not
 * the member, and is the value
 * `POST /admin/release-quarantined-conversion` takes, so withholding it made
 * the review half unusable by the release half.
 *
 * Usage:
 *   MONGO_URI='<read-only uri>' npm run review:quarantined-attribution
 */

import 'dotenv/config';
import mongoose from 'mongoose';
import type { Pool } from 'pg';

import {
  classifyQuarantineEvidence,
  collectionQuarantineEvidenceLookups,
  maskQuarantineRef,
  type QuarantineEvidenceBucket,
  type QuarantineEvidenceLookups,
} from '../src/involve/quarantine-evidence';
import {
  isPostgresScriptStore,
  openScriptPgPool,
  pgAsDate,
  pgAsNumber,
  pgScriptTable,
  redactPostgresSecrets,
} from './pg-script-pool';

const QUARANTINE_STATUS = 'quarantined';
const FLAG_REASON = 'unmatched_attribution';

// The bucketing now lives in src/involve/quarantine-evidence.ts so this review
// and the admin Held-conversions screen (#2889) classify rows identically.
type EvidenceBucket = QuarantineEvidenceBucket;
const maskId = maskQuarantineRef;

type QuarantineConversionRow = {
  _id: unknown;
  conversion_id: unknown;
  offer_id: unknown;
  user_id: unknown;
  aff_sub1: unknown;
  payout: unknown;
  currency: unknown;
  createdAt: unknown;
};

async function buildQuarantineReviewReport(
  rows: readonly QuarantineConversionRow[],
  lookups: QuarantineEvidenceLookups,
) {
  const buckets: Record<EvidenceBucket, number> = {
    same_offer: 0,
    same_brand_other_offer: 0,
    other_brand_only: 0,
    no_deeplink: 0,
    no_user: 0,
  };
  const detail: {
    ref: string;
    conversion_id: unknown;
    offer_id: unknown;
    bucket: EvidenceBucket;
    quarantined_at: string | null;
    currency: string | null;
  }[] = [];

  for (const row of rows) {
    const quarantinedAt =
      row.createdAt instanceof Date
        ? row.createdAt.toISOString().slice(0, 10)
        : row.createdAt
          ? new Date(row.createdAt as string).toISOString().slice(0, 10)
          : null;
    const record = {
      ref: maskId(row._id),
      // The release target. NOT masked, and deliberately so: `conversion_id`
      // identifies the conversion, not the member, and
      // POST /admin/release-quarantined-conversion takes exactly this value.
      conversion_id: row.conversion_id ?? null,
      offer_id: row.offer_id ?? null,
      quarantined_at: quarantinedAt,
      currency: (row.currency as string) ?? null,
    };
    const bucket = await classifyQuarantineEvidence(
      row as Record<string, unknown>,
      lookups,
    );
    buckets[bucket] += 1;
    detail.push({ ...record, bucket });
  }

  const payoutByCurrency = rows.reduce<Record<string, number>>((acc, row) => {
    const currency = (row.currency as string) ?? 'unknown';
    acc[currency] = (acc[currency] ?? 0) + (Number(row.payout) || 0);
    return acc;
  }, {});

  return {
    collection: 'conversions',
    status: QUARANTINE_STATUS,
    flag_reason: FLAG_REASON,
    total: rows.length,
    evidence_buckets: buckets,
    payout_by_currency: payoutByCurrency,
    by_offer: rows.reduce<Record<string, number>>((acc, row) => {
      const key = String(row.offer_id ?? 'none');
      acc[key] = (acc[key] ?? 0) + 1;
      return acc;
    }, {}),
    by_quarantine_date: detail.reduce<Record<string, number>>((acc, row) => {
      acc[row.quarantined_at ?? 'unknown'] =
        (acc[row.quarantined_at ?? 'unknown'] ?? 0) + 1;
      return acc;
    }, {}),
    rows: detail,
    note: 'REVIEW ONLY — nothing was released. Releasing must route through QuestConversionLifecycleService, not a direct status write; see the module docstring.',
  };
}

export async function runReviewQuarantinedAttributionPostgres(
  pool: Pool,
  schema?: string,
) {
  const conversionsTable = pgScriptTable('conversions', schema);
  const deeplinksTable = pgScriptTable('deeplinks', schema);
  const offersTable = pgScriptTable('offers', schema);

  const { rows: rawRows } = await pool.query<{
    id: string;
    conversion_id: string | number;
    offer_id: string | number;
    user_id: string | null;
    aff_sub1: string | null;
    payout: string | number;
    currency: string | null;
    created_at: unknown;
  }>(
    `SELECT id, conversion_id, offer_id, user_id, aff_sub1, payout, currency, created_at
     FROM ${conversionsTable}
     WHERE conversion_status = $1 AND flag_reason = $2
     ORDER BY id`,
    [QUARANTINE_STATUS, FLAG_REASON],
  );

  const rows: QuarantineConversionRow[] = rawRows.map((row) => ({
    _id: row.id,
    conversion_id: pgAsNumber(row.conversion_id) ?? row.conversion_id,
    offer_id: pgAsNumber(row.offer_id) ?? row.offer_id,
    user_id: row.user_id,
    aff_sub1: row.aff_sub1,
    payout: pgAsNumber(row.payout) ?? 0,
    currency: row.currency,
    createdAt: pgAsDate(row.created_at),
  }));

  const lookups: QuarantineEvidenceLookups = {
    async linkedOffers(candidateUserIds) {
      const userIds = [
        ...new Set(candidateUserIds.map((value) => String(value))),
      ];
      if (userIds.length === 0) return [];
      const { rows: links } = await pool.query<{
        id: string;
        offer_id: string | number | null;
        offer_id_text: string | null;
      }>(
        `SELECT id, offer_id, offer_id_text
         FROM ${deeplinksTable}
         WHERE user_id = ANY($1::text[])
            OR extra->>'owner_id' = ANY($1::text[])`,
        [userIds],
      );
      return links.map((link) => ({
        id: link.id,
        offer_id: pgAsNumber(link.offer_id) ?? link.offer_id_text,
        clickTimes: [],
      }));
    },
    async offerBrands(offerIds) {
      const numericOfferIds = [
        ...new Set(
          offerIds
            .map((id) => Number(id))
            .filter((id) => Number.isSafeInteger(id)),
        ),
      ];
      if (numericOfferIds.length === 0) return [];
      const { rows: offers } = await pool.query<{
        offer_id: string | number | null;
        brand_id: string | null;
      }>(
        `SELECT offer_id, brand_id
         FROM ${offersTable}
         WHERE offer_id = ANY($1::bigint[])`,
        [numericOfferIds],
      );
      return offers.map((offer) => ({
        offer_id: pgAsNumber(offer.offer_id),
        brand_id: offer.brand_id,
      }));
    },
  };

  return buildQuarantineReviewReport(rows, lookups);
}

async function main(): Promise<void> {
  if (isPostgresScriptStore(process.env)) {
    const opened = openScriptPgPool(process.env);
    try {
      const report = await runReviewQuarantinedAttributionPostgres(opened.pool);
      console.log(JSON.stringify(report, null, 2));
      return;
    } finally {
      await opened.pool.end().catch(() => undefined);
    }
  }

  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is required.');
    process.exit(2);
  }

  await mongoose.connect(uri);
  try {
    const db = mongoose.connection.db;
    const conversions = db.collection('conversions');
    const deeplinks = db.collection('deeplinks');
    const offers = db.collection('offers');

    const rows = await conversions
      .find(
        { conversion_status: QUARANTINE_STATUS, flag_reason: FLAG_REASON },
        {
          projection: {
            _id: 1,
            conversion_id: 1,
            offer_id: 1,
            user_id: 1,
            aff_sub1: 1,
            payout: 1,
            currency: 1,
            createdAt: 1,
          },
        },
      )
      .toArray();

    const lookups = collectionQuarantineEvidenceLookups({
      deeplinks,
      offers,
    });
    const report = await buildQuarantineReviewReport(
      rows as QuarantineConversionRow[],
      lookups,
    );
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(
      redactPostgresSecrets(
        error instanceof Error ? error.message : String(error),
        process.env.POSTGRES_URL,
      ),
    );
    process.exit(1);
  });
}
