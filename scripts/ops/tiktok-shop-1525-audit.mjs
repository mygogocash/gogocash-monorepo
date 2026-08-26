#!/usr/bin/env node
/**
 * #1525 TikTok Shop remediation — read-only production audit.
 *
 * Reports stuck affiliate mint reservations and TikTok-family offer rows.
 * Does NOT mutate data. Use Admin → Stuck Reservations to clear rows, then
 * apply catalogue changes per the runbook comment on #1525.
 *
 * Usage (from repo root, with production MONGO_URI in env — never paste URI in chat):
 *   MONGO_URI='…' node scripts/ops/tiktok-shop-1525-audit.mjs
 *
 * Optional JSON output:
 *   MONGO_URI='…' node scripts/ops/tiktok-shop-1525-audit.mjs --json
 */
"use strict";

import { MongoClient } from "mongodb";

const STUCK_GRACE_MS = 15 * 60 * 1000;
const RESERVATION_COLLECTION = "affiliate_mint_reservations";
const OFFER_COLLECTION = "offers";

/** Known TikTok-family Involve identities from #1525 preflight + live catalogue. */
const TIKTOK_OFFER_IDS = [4896, 5005];
const TIKTOK_MERCHANT_IDS = [103742, 103851];

const REVIEWED_TIKTOK_SHOP_DOMAINS = [
  "shop.tiktok.com",
  "tiktok.com",
  "www.tiktok.com",
];

function parseArgs(argv) {
  return { json: argv.includes("--json") };
}

function stuckCutoff() {
  return new Date(Date.now() - STUCK_GRACE_MS);
}

function summarizeOffer(offer) {
  if (!offer) return null;
  return {
    _id: String(offer._id),
    offer_id: offer.offer_id,
    merchant_id: offer.merchant_id,
    offer_name: offer.offer_name,
    offer_name_display: offer.offer_name_display,
    disabled: offer.disabled === true,
    status: offer.status,
    partner_availability: offer.partner_availability,
    source: offer.source ?? "involve",
    commission_store: offer.commission_store,
    is_platform: offer.is_platform === true,
    preview_url: offer.preview_url,
    merchant_domains: offer.merchant_domains,
    updatedAt: offer.updatedAt,
  };
}

function classifyStuckRow(row, now = Date.now()) {
  const lease = new Date(row.lease_expires_at);
  const stuckForHours =
    Math.round(((now - lease.getTime()) / 3_600_000) * 10) / 10;
  const hasProviderCode = typeof row.provider_status_code === "number";
  const hasTrackedOnReservation = Object.prototype.hasOwnProperty.call(
    row,
    "tracked_deeplink",
  );
  // Mirrors StuckReservationAdminService listStuck clearable heuristic.
  const clearable =
    !hasProviderCode && !hasTrackedOnReservation && row.status === "provider_started";
  return {
    reservation_id: String(row._id),
    user_id: String(row.user_id),
    offer_id: row.offer_id,
    merchant_id: row.merchant_id,
    status: row.status,
    lease_expires_at: lease.toISOString(),
    stuck_for_hours: stuckForHours,
    provider_status_code: hasProviderCode ? row.provider_status_code : null,
    clearable_hint: clearable,
    admin_action: clearable
      ? "Admin → Stuck Reservations → clear (if clearable=true in admin UI)"
      : "Review in Admin → Stuck Reservations (may need adopt, not clear)",
  };
}

async function main() {
  const { json } = parseArgs(process.argv.slice(2));
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) {
    console.error("MONGO_URI is required (read-only audit).");
    process.exit(1);
  }

  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
    const cutoff = stuckCutoff();

    const stuckRows = await db
      .collection(RESERVATION_COLLECTION)
      .find({
        status: "provider_started",
        lease_expires_at: { $lte: cutoff },
        $or: [
          { offer_id: { $in: TIKTOK_OFFER_IDS } },
          { merchant_id: { $in: TIKTOK_MERCHANT_IDS } },
        ],
      })
      .toArray();

    const tiktokOffers = await db
      .collection(OFFER_COLLECTION)
      .find({
        $or: [
          { offer_id: { $in: TIKTOK_OFFER_IDS } },
          { merchant_id: { $in: TIKTOK_MERCHANT_IDS } },
          { offer_name: /tiktok/i },
          { offer_name_display: /tiktok/i },
        ],
      })
      .project({
        offer_id: 1,
        merchant_id: 1,
        offer_name: 1,
        offer_name_display: 1,
        disabled: 1,
        status: 1,
        partner_availability: 1,
        source: 1,
        commission_store: 1,
        is_platform: 1,
        preview_url: 1,
        merchant_domains: 1,
        updatedAt: 1,
      })
      .toArray();

    const report = {
      schema: "gogocash.tiktok-shop-1525-audit.v1",
      generated_at: new Date().toISOString(),
      stuck_grace_minutes: STUCK_GRACE_MS / 60_000,
      stuck_reservations: stuckRows.map((row) => classifyStuckRow(row)),
      offers: tiktokOffers.map(summarizeOffer),
      recommended_merchant_domains_for_tiktok_shop_cps:
        REVIEWED_TIKTOK_SHOP_DOMAINS,
      next_steps: [
        "1. Admin → Stuck Reservations: clear clearable rows for TikTok offer_ids.",
        "2. Confirm TikTok Shop CPS is live with Involve (offer 5005/103851 or successor).",
        "3. Re-enable CPS row; set merchant_domains from recommended list (hostname only).",
        "4. Disable or relabel offer 4896 (TikTok B2B) so it is not consumer TikTok Shop.",
        "5. npm run inventory:merchant-domain-authority -w gogocash-api (after MONGO_URI set).",
        "6. Device proof: brand + product click-out; watch PostHog for 503 on corrected offerId.",
      ],
    };

    if (json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    console.log("=== TikTok Shop #1525 audit (read-only) ===\n");
    console.log(`Generated: ${report.generated_at}`);
    console.log(`Stuck reservation grace: ${report.stuck_grace_minutes} minutes\n`);

    console.log(`Stuck reservations (provider_started, lease expired): ${report.stuck_reservations.length}`);
    if (report.stuck_reservations.length === 0) {
      console.log("  (none for TikTok offer/merchant ids)\n");
    } else {
      for (const row of report.stuck_reservations) {
        console.log(
          `  - ${row.reservation_id} offer=${row.offer_id} merchant=${row.merchant_id} stuck=${row.stuck_for_hours}h clearable_hint=${row.clearable_hint}`,
        );
        console.log(`    ${row.admin_action}`);
      }
      console.log("");
    }

    console.log(`TikTok-family offer rows: ${report.offers.length}`);
    for (const offer of report.offers) {
      const mintable =
        !offer.disabled &&
        offer.status !== "pending_review" &&
        offer.status !== "rejected" &&
        offer.partner_availability !== "unavailable";
      console.log(
        `  - ${offer._id} offer=${offer.offer_id} merchant=${offer.merchant_id} name="${offer.offer_name_display ?? offer.offer_name}" store=${offer.commission_store}% disabled=${offer.disabled} mintable=${mintable}`,
      );
      console.log(`    preview: ${offer.preview_url ?? "(none)"}`);
      console.log(
        `    merchant_domains: ${Array.isArray(offer.merchant_domains) ? offer.merchant_domains.join(", ") : offer.merchant_domains ?? "(absent)"}`,
      );
    }

    console.log("\nRecommended domains for TikTok Shop CPS (after Involve sign-off):");
    console.log(`  ${REVIEWED_TIKTOK_SHOP_DOMAINS.join(", ")}`);
    console.log("\nNext steps:");
    for (const step of report.next_steps) {
      console.log(`  ${step}`);
    }
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
