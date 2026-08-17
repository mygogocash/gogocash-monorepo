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

const QUARANTINE_STATUS = 'quarantined';
const FLAG_REASON = 'unmatched_attribution';

type EvidenceBucket =
  | 'same_offer'
  | 'same_brand_other_offer'
  | 'other_brand_only'
  | 'no_deeplink'
  | 'no_user';

/** Last 6 of the id — enough to look up, not enough to identify. */
function maskId(id: unknown): string {
  const raw = String(id ?? '');
  return raw.length <= 6 ? raw : `...${raw.slice(-6)}`;
}

/**
 * The member behind a quarantined row. `user_id` when the ingest resolved one,
 * otherwise the `user_id:<hex>` tag the network echoes back on `aff_sub1` —
 * the tag whose presence is why #1874 says attribution is not in doubt.
 */
function resolveUserId(row: {
  user_id?: unknown;
  aff_sub1?: unknown;
}): string | null {
  if (row.user_id) return String(row.user_id);
  const match = /user_id[:=]([0-9a-fA-F]{24})/.exec(String(row.aff_sub1 ?? ''));
  return match ? match[1] : null;
}

async function main(): Promise<void> {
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
      const userId = resolveUserId(row as { user_id?: unknown; aff_sub1?: unknown });
      const record = {
        ref: maskId(row._id),
        // The release target. NOT masked, and deliberately so: `conversion_id`
        // identifies the conversion, not the member, and
        // POST /admin/release-quarantined-conversion takes exactly this value.
        // Masking it left an operator with no path from "the review named
        // these rows" to "here are the ids to release" — the review half was
        // unusable by the release half.
        conversion_id: row.conversion_id ?? null,
        offer_id: row.offer_id ?? null,
        quarantined_at: row.createdAt
          ? new Date(row.createdAt as string).toISOString().slice(0, 10)
          : null,
        currency: (row.currency as string) ?? null,
      };

      if (!userId) {
        buckets.no_user += 1;
        detail.push({ ...record, bucket: 'no_user' });
        continue;
      }

      const candidateIds: unknown[] = [userId];
      try {
        candidateIds.push(new mongoose.Types.ObjectId(userId));
      } catch {
        // Tag was not an ObjectId; the string form is the only lookup key.
      }

      const links = await deeplinks
        .find(
          {
            $or: [
              { user_id: { $in: candidateIds } },
              { owner_id: { $in: candidateIds } },
            ],
          },
          { projection: { offer_id: 1 } },
        )
        .toArray();

      if (links.length === 0) {
        buckets.no_deeplink += 1;
        detail.push({ ...record, bucket: 'no_deeplink' });
        continue;
      }
      if (links.some((link) => String(link.offer_id) === String(row.offer_id))) {
        buckets.same_offer += 1;
        detail.push({ ...record, bucket: 'same_offer' });
        continue;
      }

      const convertingOffer = await offers.findOne(
        { offer_id: row.offer_id },
        { projection: { brand_id: 1 } },
      );
      const linkedOffers = await offers
        .find(
          { offer_id: { $in: [...new Set(links.map((l) => l.offer_id))] } },
          { projection: { brand_id: 1 } },
        )
        .toArray();
      const sameBrand =
        convertingOffer?.brand_id != null &&
        linkedOffers.some(
          (offer) => String(offer.brand_id) === String(convertingOffer.brand_id),
        );

      const bucket: EvidenceBucket = sameBrand
        ? 'same_brand_other_offer'
        : 'other_brand_only';
      buckets[bucket] += 1;
      detail.push({ ...record, bucket });
    }

    // Split per currency: a mixed THB/USD total is not a number anyone can act
    // on, and #1874 flags exactly that caveat.
    const payoutByCurrency = rows.reduce<Record<string, number>>((acc, row) => {
      const currency = (row.currency as string) ?? 'unknown';
      acc[currency] = (acc[currency] ?? 0) + (Number(row.payout) || 0);
      return acc;
    }, {});

    console.log(
      JSON.stringify(
        {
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
          by_quarantine_date: detail.reduce<Record<string, number>>(
            (acc, row) => {
              acc[row.quarantined_at ?? 'unknown'] =
                (acc[row.quarantined_at ?? 'unknown'] ?? 0) + 1;
              return acc;
            },
            {},
          ),
          rows: detail,
          note: 'REVIEW ONLY — nothing was released. Releasing must route through QuestConversionLifecycleService, not a direct status write; see the module docstring.',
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
