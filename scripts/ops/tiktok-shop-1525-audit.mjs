#!/usr/bin/env node
/**
 * #1525 TikTok Shop remediation — read-only production audit.
 *
 * Reports stuck affiliate mint reservations and TikTok-family offer rows.
 * Does NOT mutate data. user_id is hashed; preview_url query strings are stripped.
 *
 * Usage (from repo root, with production MONGO_URI or DATA_STORE=postgres POSTGRES_URL in env — never paste URI in chat):
 *   MONGO_URI='…' node scripts/ops/tiktok-shop-1525-audit.mjs
 *   MONGO_URI='…' node scripts/ops/tiktok-shop-1525-audit.mjs --json
 *   DATA_STORE=postgres POSTGRES_URL='…' node scripts/ops/tiktok-shop-1525-audit.mjs --json
 */
"use strict";

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

import {
  REVIEWED_TIKTOK_SHOP_DOMAINS,
  STUCK_GRACE_MS,
  TIKTOK_MERCHANT_IDS,
  TIKTOK_OFFER_IDS,
  classifyStuckRow,
  mapPgOfferRow,
  mapPgReservationRow,
  redactSecrets,
  resolveDataStore,
  summarizeOffer,
  validatePostgresUrl,
} from "./tiktok-shop-1525-lib.mjs";

const RESERVATION_COLLECTION = "affiliate_mint_reservations";
const OFFER_COLLECTION = "offers";
const PG_STATEMENT_TIMEOUT_MS = 20_000;

function parseArgs(argv) {
  return { json: argv.includes("--json") };
}

async function fetchAuditDataMongo({ uri, cutoff }) {
  const { MongoClient } = await import("mongodb");
  const client = new MongoClient(uri);
  await client.connect();
  try {
    const db = client.db();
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

    return { stuckRows, tiktokOffers };
  } finally {
    await client.close();
  }
}

async function fetchAuditDataPostgres({ postgresUrl, cutoff }) {
  const validatedUrl = validatePostgresUrl(postgresUrl);
  const { Client } = createRequire(
    resolve(dirname(fileURLToPath(import.meta.url)), "../../apps/api/package.json"),
  )("pg");
  const client = new Client({
    connectionString: validatedUrl,
    statement_timeout: PG_STATEMENT_TIMEOUT_MS,
    query_timeout: PG_STATEMENT_TIMEOUT_MS + 10_000,
    connectionTimeoutMillis: 15_000,
    application_name: "tiktok-shop-1525-audit",
  });
  await client.connect();
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    try {
      await client.query(
        `SET LOCAL statement_timeout = '${PG_STATEMENT_TIMEOUT_MS}ms'`,
      );
      const stuckResult = await client.query(
        `SELECT id, user_id, offer_id, merchant_id, status, lease_expires_at,
                provider_status_code, tracked_deeplink, tracked_deeplink_kind
         FROM affiliate_mint_reservations
         WHERE status = 'provider_started'
           AND lease_expires_at IS NOT NULL
           AND lease_expires_at <= $1
           AND (offer_id = ANY($2::numeric[]) OR merchant_id = ANY($3::numeric[]))`,
        [cutoff, TIKTOK_OFFER_IDS, TIKTOK_MERCHANT_IDS],
      );
      const offersResult = await client.query(
        `SELECT id, offer_id, merchant_id, offer_name, offer_name_display,
                disabled, status, partner_availability, source, commission_store,
                is_platform, preview_url, merchant_domains, updated_at
         FROM offers
         WHERE offer_id = ANY($1::bigint[])
            OR merchant_id = ANY($2::bigint[])
            OR offer_name ~* $3
            OR offer_name_display ~* $3`,
        [TIKTOK_OFFER_IDS, TIKTOK_MERCHANT_IDS, "tiktok"],
      );
      await client.query("COMMIT");
      return {
        stuckRows: stuckResult.rows.map(mapPgReservationRow),
        tiktokOffers: offersResult.rows.map(mapPgOfferRow),
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    await client.end().catch(() => {});
  }
}

export async function runAudit({
  dataStore = "mongo",
  uri,
  postgresUrl,
  json,
  now = Date.now(),
}) {
  if (dataStore === "postgres") {
    if (!postgresUrl) {
      console.error("POSTGRES_URL is required (read-only audit).");
      process.exitCode = 1;
      return 1;
    }
  } else if (!uri) {
    console.error("MONGO_URI is required (read-only audit).");
    process.exitCode = 1;
    return 1;
  }

  const cutoff = new Date(now - STUCK_GRACE_MS);
  const { stuckRows, tiktokOffers } =
    dataStore === "postgres"
      ? await fetchAuditDataPostgres({ postgresUrl, cutoff })
      : await fetchAuditDataMongo({ uri, cutoff });

    const report = {
      schema: "gogocash.tiktok-shop-1525-audit.v1",
      generated_at: new Date(now).toISOString(),
      stuck_grace_minutes: STUCK_GRACE_MS / 60_000,
      stuck_reservations: stuckRows.map((row) => classifyStuckRow(row, now)),
      offers: tiktokOffers.map(summarizeOffer),
      recommended_merchant_domains_for_tiktok_shop_cps:
        REVIEWED_TIKTOK_SHOP_DOMAINS,
      next_steps: [
        "1. Clear clearable rows for wrong B2B offer 4896 (Admin UI or remediate --apply).",
        "2. Confirm TikTok Shop CPS is live with Involve (offer 5005/103851 or successor).",
        "3. Re-enable CPS row; set merchant_domains from recommended list (hostname only).",
        "4. Keep offer 4896 disabled so it is not consumer TikTok Shop.",
        "5. npm run inventory:merchant-domain-authority -w gogocash-api (after MONGO_URI set).",
        "6. Device proof: brand + product click-out; watch PostHog for 503 on corrected offerId.",
      ],
    };

    if (json) {
      console.log(JSON.stringify(report, null, 2));
      return 0;
    }

    console.log("=== TikTok Shop #1525 audit (read-only) ===\n");
    console.log(`Generated: ${report.generated_at}`);
    console.log(
      `Stuck reservation grace: ${report.stuck_grace_minutes} minutes\n`,
    );

    console.log(
      `Stuck reservations (provider_started, lease expired): ${report.stuck_reservations.length}`,
    );
    if (report.stuck_reservations.length === 0) {
      console.log("  (none for TikTok offer/merchant ids)\n");
    } else {
      for (const row of report.stuck_reservations) {
        console.log(
          `  - ${row.reservation_id} offer=${row.offer_id} merchant=${row.merchant_id} stuck=${row.stuck_for_hours}h clearable_hint=${row.clearable_hint} user=${row.user_id_opaque}`,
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

    console.log(
      "\nRecommended domains for TikTok Shop CPS (after Involve sign-off):",
    );
    console.log(`  ${REVIEWED_TIKTOK_SHOP_DOMAINS.join(", ")}`);
    console.log("\nNext steps:");
    for (const step of report.next_steps) {
      console.log(`  ${step}`);
    }
    return 0;
}

async function main() {
  const { json } = parseArgs(process.argv.slice(2));
  const dataStore = resolveDataStore(process.env);
  if (dataStore === "postgres") {
    const postgresUrl = process.env.POSTGRES_URL?.trim();
    if (!postgresUrl) {
      console.error("POSTGRES_URL is required (read-only audit).");
      process.exitCode = 1;
      return;
    }
    const code = await runAudit({ dataStore, postgresUrl, json });
    process.exitCode = code;
    return;
  }
  const uri = process.env.MONGO_URI?.trim();
  if (!uri) {
    console.error("MONGO_URI is required (read-only audit).");
    process.exitCode = 1;
    return;
  }
  const code = await runAudit({ dataStore, uri, json });
  process.exitCode = code;
}

function isDirectExecution() {
  return (
    Boolean(process.argv[1]) &&
    resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}

if (isDirectExecution()) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(redactSecrets(message, process.env));
    process.exitCode = 1;
  });
}
