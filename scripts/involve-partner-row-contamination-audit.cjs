#!/usr/bin/env node
"use strict";

/**
 * READ-ONLY audit for cross-merchant partner-row contamination.
 *
 * WHY THIS EXISTS
 * ---------------
 * `InvolveService.findOfferByOfferId` used to read the LIST endpoint
 * (`POST /offers/all`, `limit: 1`) and return row [0] WITHOUT checking that the
 * row belonged to the requested merchant. The admin "Auto applying with N% fee"
 * button routes through it and PERSISTS the result onto the brand being edited
 * (commission-management `mergePartnerFeed` -> `offerModel.updateOne`). So if
 * upstream ignored the `offer_id` filter, every click wrote ONE foreign
 * merchant's `commissions` AND `tracking_link` onto another brand's document.
 *
 * A wrong `tracking_link` is an attribution/revenue defect, not a cosmetic one.
 *
 * This script only MEASURES the blast radius. It performs NO writes, opens no
 * transactions, and needs no non-production guard: every operation is a read.
 * Repairing the affected documents is a separate, explicitly-approved step
 * (re-sync from the partner — never hand-edit money fields).
 *
 * TARGET: Railway **`production`** is the live stack behind
 * `admin.gogocash.co`; `admin-beta` is only a redirecting compatibility alias.
 * The database is the Railway `MongoDB` service, whose URI usually has NO
 * database path, so pass MONGODB_DB explicitly or the driver silently reads
 * `test` (guarded: exit 3).
 *
 * USAGE
 *   MONGODB_DB=gogocash MONGODB_URI='mongodb://…' node scripts/involve-partner-row-contamination-audit.cjs
 *   MONGODB_DB=gogocash MONGODB_URI='…' node scripts/involve-partner-row-contamination-audit.cjs --json
 *
 * RUNNING IT AGAINST PRODUCTION FROM A LAPTOP — three non-obvious details, each of
 * which produced a confusing failure the first time:
 *   1. The Railway environment is `production` — see TARGET above.
 *   2. `MONGO_PUBLIC_URL` on the MongoDB service points at the PRIVATE domain
 *      (`mongodb.railway.internal`), unresolvable off-platform. Compose the
 *      public URI from MONGOUSER / MONGOPASSWORD / RAILWAY_TCP_PROXY_DOMAIN /
 *      RAILWAY_TCP_PROXY_PORT instead.
 *   3. Append `?directConnection=true`. Without it the driver reads the replica
 *      set config, which advertises `mongodb.railway.internal`, and fails there
 *      even though the seed host was reachable.
 *
 *   railway variables --service MongoDB --environment production --kv \
 *     | node -e 'let r="";process.stdin.on("data",c=>r+=c);process.stdin.on("end",()=>{
 *         const e={};for(const l of r.split("\n")){const i=l.indexOf("=");if(i>0)e[l.slice(0,i).trim()]=l.slice(i+1);}
 *         const uri="mongodb://"+encodeURIComponent(e.MONGOUSER)+":"+encodeURIComponent(e.MONGOPASSWORD)
 *           +"@"+e.RAILWAY_TCP_PROXY_DOMAIN+":"+e.RAILWAY_TCP_PROXY_PORT+"/?directConnection=true";
 *         require("child_process").spawnSync("node",["scripts/involve-partner-row-contamination-audit.cjs"],
 *           {stdio:"inherit",env:{...process.env,MONGODB_URI:uri,MONGODB_DB:"gogocash"}});})'
 *
 * The credential goes straight into the child process env and is never printed.
 *
 * EXIT CODES
 *   0  audit ran; no contamination signal found
 *   1  audit could not run (bad/missing connection details)
 *   2  audit ran; contamination signal FOUND (see the report)
 *   3  audit examined ZERO offers — INCONCLUSIVE, not clean (wrong database?)
 */

const { MongoClient } = require("mongodb");

const REPORT_SCHEMA = "gogocash.involve-partner-row-contamination.v1";
const OFFER_COLLECTION = "offers";
/**
 * Which offers went through the unguarded Involve lookup.
 *
 * NOT just `source: 'involve'`. commission-management resolves the network with
 * `affiliateNetworkIdForSource(offer.source ?? 'involve')`, so a doc with a
 * MISSING or null `source` is treated as Involve and routed to the same lookup.
 * On the live beta catalogue that is the overwhelming majority — 261 of 262 have
 * `source: null` — so filtering on 'involve' alone examined ZERO documents and
 * the audit reported INCONCLUSIVE against real data. Mirror the API's own
 * defaulting or the audit is blind exactly where the bug lives.
 */
const INVOLVE_SCOPED_FILTER = {
  $or: [{ source: "involve" }, { source: null }, { source: { $exists: false } }],
};

/** Anything still wrapped in <…> is an unsubstituted usage placeholder. */
const PLACEHOLDER_PATTERN = /^['"]?<[^>]*>['"]?$/;

/**
 * Validate a connection string BEFORE handing it to the driver, whose own error
 * ("Invalid scheme, expected connection string to start with …") does not say
 * what to do about it.
 *
 * Never include the offending value in an error message: it may be a live
 * credential, and an error string is the easiest place for one to end up in a
 * terminal scrollback, a screenshot, or a pasted transcript.
 */
function validateUri(raw) {
  const uri = typeof raw === "string" ? raw.trim() : "";
  if (!uri) {
    throw new Error(
      "MONGODB_URI is required.\n" +
        "  Set it to the beta connection string, e.g.:\n" +
        "    MONGODB_URI=\"$(your-secret-lookup)\" node scripts/involve-partner-row-contamination-audit.cjs\n" +
        "  Read it from your secret store (Railway service variables) — do not paste a credential into a shared channel.",
    );
  }
  if (PLACEHOLDER_PATTERN.test(uri)) {
    throw new Error(
      "MONGODB_URI is still the usage placeholder — substitute the real connection string.\n" +
        "  The README example uses <beta-uri> as a stand-in; replace the whole token, angle brackets included.\n" +
        "  Read it from your secret store (Railway service variables) — do not paste a credential into a shared channel.",
    );
  }
  if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
    throw new Error(
      'MONGODB_URI must start with "mongodb://" or "mongodb+srv://".\n' +
        "  (The value was not echoed here — it may be a credential.)",
    );
  }
  return uri;
}

function requireUri() {
  return validateUri(process.env.MONGODB_URI);
}

/**
 * Extract the id an Involve tracking link carries in its `offer_id=` parameter.
 *
 * CAUTION — that parameter is Involve's MERCHANT id, despite its name. Measured
 * against the live beta catalogue (262 offers, 2026-07-25): 255 matched the
 * document's `merchant_id`, ZERO matched its `offer_id`. Comparing it to
 * `offer_id` flags 261/262 documents and buries the genuine cases.
 *
 * Returns null when no id is embedded — many link shapes legitimately omit one,
 * and absence is NOT evidence of contamination.
 */
function embeddedOfferId(trackingLink) {
  if (typeof trackingLink !== "string" || !trackingLink) return null;
  const match = trackingLink.match(/[?&#/](?:offer_id|offerid|oid)=(\d+)/i);
  return match ? Number(match[1]) : null;
}

function summarizeCommissions(commissions) {
  if (!Array.isArray(commissions) || commissions.length === 0) return "(none)";
  return JSON.stringify(commissions);
}

/**
 * Pure detection over already-loaded offer documents. Split out from the Mongo
 * read so it is testable without a database — a false negative here would
 * wrongly declare money data clean.
 */
function detectContamination(offers) {
  // Signal 1 — the strongest: this document's tracking_link points at a
  // DIFFERENT offer than the document itself. Only the unguarded write path
  // could produce that.
  const mismatchedTrackingLinks = [];
  // Signal 2 — several distinct merchants sharing one tracking_link.
  const byTrackingLink = new Map();
  // Signal 3 — several distinct merchants sharing an identical commissions
  // array. Weaker on its own (a flat network-wide rate is legitimate), so it is
  // reported as context, not proof.
  const byCommissions = new Map();

  // merchant_id -> display name, so a foreign link can be attributed to the
  // brand that legitimately owns it (that is the row the partner feed returned).
  const ownerByMerchantId = new Map();
  for (const offer of offers) {
    const mid = Number(offer.merchant_id);
    if (Number.isFinite(mid) && !ownerByMerchantId.has(mid)) {
      ownerByMerchantId.set(
        mid,
        offer.offer_name_display || offer.offer_name || `merchant ${mid}`,
      );
    }
  }

  for (const offer of offers) {
    const ownId = Number(offer.offer_id);
    const ownMerchantId = Number(offer.merchant_id);
    const linkId = embeddedOfferId(offer.tracking_link);
    // The link belongs to this document if its id is this doc's merchant_id
    // (the normal case) or, defensively, its offer_id. Anything else is a row
    // that belongs to a DIFFERENT merchant.
    const linkIsForeign =
      linkId !== null &&
      linkId !== ownMerchantId &&
      !(Number.isFinite(ownId) && linkId === ownId);
    if (linkIsForeign) {
      mismatchedTrackingLinks.push({
        _id: String(offer._id),
        offer_id: ownId,
        merchant_id: Number.isFinite(ownMerchantId) ? ownMerchantId : null,
        name: offer.offer_name_display || offer.offer_name || null,
        tracking_link_points_at_merchant_id: linkId,
        foreign_link_owner: ownerByMerchantId.get(linkId) ?? null,
        tracking_link: offer.tracking_link,
        commissions: summarizeCommissions(offer.commissions),
        commission_store: offer.commission_store ?? null,
        datetime_updated: offer.datetime_updated ?? null,
      });
    }

    if (typeof offer.tracking_link === "string" && offer.tracking_link.trim()) {
      const bucket = byTrackingLink.get(offer.tracking_link) ?? [];
      bucket.push(offer);
      byTrackingLink.set(offer.tracking_link, bucket);
    }

    const commissionsKey = summarizeCommissions(offer.commissions);
    if (commissionsKey !== "(none)") {
      const bucket = byCommissions.get(commissionsKey) ?? [];
      bucket.push(offer);
      byCommissions.set(commissionsKey, bucket);
    }
  }

  const describe = (offer) => ({
    _id: String(offer._id),
    offer_id: Number(offer.offer_id),
    merchant_id: offer.merchant_id ?? null,
    name: offer.offer_name_display || offer.offer_name || null,
  });

  const distinctMerchants = (bucket) =>
    new Set(bucket.map((o) => Number(o.offer_id))).size;

  const sharedTrackingLinks = [...byTrackingLink.entries()]
    .filter(([, bucket]) => distinctMerchants(bucket) > 1)
    .map(([trackingLink, bucket]) => ({
      tracking_link: trackingLink,
      offer_count: bucket.length,
      offers: bucket.map(describe),
    }))
    .sort((a, b) => b.offer_count - a.offer_count);

  const sharedCommissions = [...byCommissions.entries()]
    .filter(([, bucket]) => distinctMerchants(bucket) > 1)
    .map(([commissions, bucket]) => ({
      commissions,
      offer_count: bucket.length,
      sample_offers: bucket.slice(0, 10).map(describe),
    }))
    .sort((a, b) => b.offer_count - a.offer_count);

  return {
    schema: REPORT_SCHEMA,
    involve_offers_scanned: offers.length,
    // Proof of contamination.
    mismatched_tracking_links: mismatchedTrackingLinks,
    shared_tracking_links: sharedTrackingLinks,
    // Context only — a genuinely flat network-wide rate looks like this too.
    shared_commissions_groups: sharedCommissions,
  };
}

/** True when the report contains PROOF of a cross-merchant write. */
function isContaminated(report) {
  return (
    report.mismatched_tracking_links.length > 0 ||
    report.shared_tracking_links.length > 0
  );
}

/**
 * True when the run examined nothing, so its "no contamination" is meaningless.
 *
 * Railway's Mongo connection string frequently has no database path, in which
 * case `client.db()` resolves to `test`, matches zero offers, and produces a
 * report indistinguishable from a clean catalogue. Reporting that as clean would
 * wrongly close the investigation, so it is surfaced as INCONCLUSIVE instead.
 */
function scanIsInconclusive(report) {
  return report.involve_offers_scanned === 0;
}

/** Reads every Involve offer (read-only) and runs {@link detectContamination}. */
async function audit(db) {
  const offers = await db
    .collection(OFFER_COLLECTION)
    .find(
      INVOLVE_SCOPED_FILTER,
      {
        projection: {
          _id: 1,
          offer_id: 1,
          offer_name: 1,
          offer_name_display: 1,
          merchant_id: 1,
          commissions: 1,
          commission_store: 1,
          tracking_link: 1,
          datetime_updated: 1,
        },
      },
    )
    .toArray();
  return detectContamination(offers);
}

function printHuman(report) {
  const line = (s) => process.stdout.write(`${s}\n`);
  line("");
  line("Involve cross-merchant partner-row contamination audit (READ-ONLY)");
  line("=================================================================");
  line(`Involve offers scanned: ${report.involve_offers_scanned}`);
  line("");

  if (scanIsInconclusive(report)) {
    line("RESULT: INCONCLUSIVE — zero Involve offers were examined.");
    line("");
    line("  This is NOT a clean bill of health; the audit looked at nothing.");
    line("  Most likely the connection string carries no database path, so the");
    line("  driver defaulted to `test`. Name the database explicitly:");
    line("");
    line(
      "    MONGODB_DB=gogocash MONGODB_URI='…' node scripts/involve-partner-row-contamination-audit.cjs",
    );
    line("");
    line(
      "  If offers exist but none have source:'involve', that is itself worth",
      );
    line("  knowing — check the `source` values present in the collection.");
    line("");
    return true;
  }

  line(
    `[1] Documents carrying ANOTHER merchant's tracking_link: ${report.mismatched_tracking_links.length}`,
  );
  line("    This is proof the unguarded lookup overwrote the document.");
  for (const row of report.mismatched_tracking_links.slice(0, 25)) {
    line(
      `    - offer_id ${row.offer_id} (${row.name ?? "unnamed"}, merchant ${row.merchant_id}) -> link belongs to merchant ${row.tracking_link_points_at_merchant_id}` +
        (row.foreign_link_owner ? ` = "${row.foreign_link_owner}"` : ""),
    );
    line(`      commissions=${row.commissions} updated=${row.datetime_updated}`);
  }
  if (report.mismatched_tracking_links.length > 25) {
    line(
      `    …and ${report.mismatched_tracking_links.length - 25} more (use --json for the full list)`,
    );
  }
  line("");

  line(
    `[2] tracking_links shared by more than one merchant: ${report.shared_tracking_links.length}`,
  );
  for (const group of report.shared_tracking_links.slice(0, 15)) {
    line(
      `    - ${group.offer_count} offers share: ${group.tracking_link.slice(0, 110)}`,
    );
    line(
      `      offer_ids: ${group.offers.map((o) => o.offer_id).join(", ")}`,
    );
  }
  line("");

  line(
    `[3] Identical commissions arrays across merchants (CONTEXT, not proof): ${report.shared_commissions_groups.length}`,
  );
  for (const group of report.shared_commissions_groups.slice(0, 10)) {
    line(`    - ${group.offer_count} offers share commissions ${group.commissions}`);
    line(
      `      sample offer_ids: ${group.sample_offers.map((o) => o.offer_id).join(", ")}`,
    );
  }
  line("");

  const contaminated = isContaminated(report);
  line(
    contaminated
      ? "RESULT: contamination signal FOUND. Repair = re-sync the listed offers from the partner. Do NOT hand-edit commissions or tracking_link."
      : "RESULT: no contamination signal in tracking_link data. If group [3] is large, that is most likely a genuinely flat network rate — confirm against the partner dashboard.",
  );
  line("");
  return contaminated;
}

async function main() {
  const asJson = process.argv.includes("--json");
  const uri = requireUri();
  const client = new MongoClient(uri, {
    readPreference: "secondaryPreferred",
    appName: "gogocash-script-involve-partner-row-contamination-audit",
  });
  try {
    await client.connect();
    const db = process.env.MONGODB_DB
      ? client.db(process.env.MONGODB_DB.trim())
      : client.db();
    const report = await audit(db);
    if (asJson) {
      process.stdout.write(
        `${JSON.stringify({ ...report, inconclusive: scanIsInconclusive(report) }, null, 2)}\n`,
      );
      // Inconclusive must not exit 0 — a caller gating on success would read
      // "scanned nothing" as "nothing wrong".
      if (scanIsInconclusive(report)) return 3;
      return isContaminated(report) ? 2 : 0;
    }
    printHuman(report);
    if (scanIsInconclusive(report)) return 3;
    return isContaminated(report) ? 2 : 0;
  } finally {
    await client.close();
  }
}

module.exports = {
  // REPORT_SCHEMA is deliberately NOT re-exported: nothing imports it, so the
  // dead-code gate (npx knip, feeds the required ci-gate) flags it as unused.
  // It is still used internally as the report's `schema` field. If a consumer
  // ever needs to assert that on-the-wire value, pin the literal in
  // involve-partner-row-contamination-audit.test.mjs rather than re-exporting.
  audit,
  detectContamination,
  embeddedOfferId,
  isContaminated,
  scanIsInconclusive,
  validateUri,
};

// Only run when invoked directly, so the detection logic stays importable.
if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    });
}
