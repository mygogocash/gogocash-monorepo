import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const {
  audit,
  detectContamination,
  embeddedOfferId,
  isContaminated,
  scanIsInconclusive,
  validateUri,
  REPORT_SCHEMA,
} = require("./involve-partner-row-contamination-audit.cjs");

// FALSE-NEGATIVE GUARD. Railway's Mongo connection string often carries no
// database path, so `client.db()` silently lands on `test`, matches zero offers,
// and the report looks identical to a genuinely clean catalogue. "Scanned
// nothing" must never be reportable as "found nothing wrong" — that is the one
// outcome that would wrongly end this investigation.
test("scanIsInconclusive > given zero offers scanned > then the run is inconclusive, not clean", () => {
  const report = detectContamination([]);

  assert.equal(report.involve_offers_scanned, 0);
  assert.equal(isContaminated(report), false);
  assert.equal(scanIsInconclusive(report), true);
});

test("scanIsInconclusive > given offers were scanned > then the run is conclusive", () => {
  const report = detectContamination([
    {
      _id: "a",
      offer_id: 1001,
      tracking_link: "https://invol.co/aff_m?offer_id=1001",
      commissions: [{ Commission: "2.80%" }],
    },
  ]);

  assert.equal(scanIsInconclusive(report), false);
});

// Mirrors the REPORT_SCHEMA assertion in affiliate-mint-reconciliation.spec.ts —
// this codebase tags every audit/reconciliation report with a schema string so
// external tooling can key off it. Pin it here, not just export it, so a
// future rename is a deliberate choice rather than a silent break.
test("detectContamination > given offers were scanned > then the report is tagged with REPORT_SCHEMA", () => {
  const report = detectContamination([
    {
      _id: "a",
      offer_id: 1001,
      tracking_link: "https://invol.co/aff_m?offer_id=1001",
      commissions: [{ Commission: "2.80%" }],
    },
  ]);

  assert.equal(report.schema, REPORT_SCHEMA);
});

// The usage example in the header uses a <beta-uri> placeholder. Running it
// verbatim is the single most likely first mistake, and the raw driver error
// ("Invalid scheme…") does not tell you to substitute it. Fail with guidance.
test("validateUri > given the usage placeholder verbatim > then says to substitute it", () => {
  assert.throws(() => validateUri("<beta-uri>"), /placeholder/i);
  assert.throws(() => validateUri("'<beta-uri>'"), /placeholder/i);
  assert.throws(() => validateUri("<your-uri-here>"), /placeholder/i);
});

test("validateUri > given a missing value > then names the variable to set", () => {
  assert.throws(() => validateUri(""), /MONGODB_URI/);
  assert.throws(() => validateUri(undefined), /MONGODB_URI/);
  assert.throws(() => validateUri("   "), /MONGODB_URI/);
});

test("validateUri > given a non-Mongo scheme > then rejects before connecting", () => {
  assert.throws(() => validateUri("https://example.com"), /mongodb/i);
  assert.throws(() => validateUri("postgres://localhost/db"), /mongodb/i);
});

test("validateUri > given a valid connection string > then returns it trimmed", () => {
  assert.equal(
    validateUri("  mongodb+srv://u:p@cluster0.abc.mongodb.net/gogocash  "),
    "mongodb+srv://u:p@cluster0.abc.mongodb.net/gogocash",
  );
  assert.equal(
    validateUri("mongodb://localhost:27017/gogocash"),
    "mongodb://localhost:27017/gogocash",
  );
});

test("validateUri > given an invalid value > then the error never echoes the value back", () => {
  // The value may be a real credential; an error message is the easiest place
  // for one to leak into a terminal log, a screenshot, or a pasted transcript.
  const secret = "mongodb://admin:sup3r-s3cret@cluster0.abc.mongodb.net";
  try {
    validateUri(`${secret}?bad`.replace("mongodb://", "ftp://"));
    assert.fail("expected a throw");
  } catch (error) {
    assert.ok(
      !error.message.includes("sup3r-s3cret"),
      `credential leaked into the error message: ${error.message}`,
    );
  }
});

// This audit decides whether money data (commissions, tracking_link) is corrupt.
// A false NEGATIVE is the dangerous direction: it would declare contaminated
// brands clean and end the investigation. These run without a database.

test("embeddedOfferId > given a link carrying its offer id > then extracts it", () => {
  assert.equal(
    embeddedOfferId("https://invol.co/aff_m?offer_id=4821&aff_id=99"),
    4821,
  );
  assert.equal(embeddedOfferId("https://invol.co/x?oid=77"), 77);
});

test("embeddedOfferId > given a link with no offer id > then null (absence is not evidence)", () => {
  assert.equal(embeddedOfferId("https://invol.co/aff_m?aff_id=99"), null);
  assert.equal(embeddedOfferId(""), null);
  assert.equal(embeddedOfferId(undefined), null);
});

test("embeddedOfferId > given an id that merely appears inside another value > then does not false-positive", () => {
  // `merchant_offer_id` must not be mistaken for `offer_id`.
  assert.equal(embeddedOfferId("https://invol.co/x?merchant_offer_id=1234"), null);
});

test("detectContamination > given a tracking_link pointing at another offer > then flags it as proof", () => {
  const report = detectContamination([
    {
      _id: "a",
      offer_id: 1001,
      offer_name_display: "Brand A",
      tracking_link: "https://invol.co/aff_m?offer_id=999",
      commissions: [{ Commission: "2.80%" }],
    },
  ]);

  assert.equal(report.mismatched_tracking_links.length, 1);
  assert.equal(
    report.mismatched_tracking_links[0].tracking_link_points_at_merchant_id,
    999,
  );
  assert.equal(report.mismatched_tracking_links[0].offer_id, 1001);
  assert.equal(isContaminated(report), true);
});

test("detectContamination > given two merchants sharing one tracking_link > then flags the shared link", () => {
  const report = detectContamination([
    {
      _id: "a",
      offer_id: 1001,
      tracking_link: "https://invol.co/aff_m?aff_id=99",
      commissions: [{ Commission: "2.80%" }],
    },
    {
      _id: "b",
      offer_id: 1002,
      tracking_link: "https://invol.co/aff_m?aff_id=99",
      commissions: [{ Commission: "2.80%" }],
    },
  ]);

  assert.equal(report.shared_tracking_links.length, 1);
  assert.equal(report.shared_tracking_links[0].offer_count, 2);
  assert.deepEqual(
    report.shared_tracking_links[0].offers.map((o) => o.offer_id),
    [1001, 1002],
  );
  assert.equal(isContaminated(report), true);
});

test("detectContamination > given healthy per-merchant rows > then reports clean", () => {
  const report = detectContamination([
    {
      _id: "a",
      offer_id: 1001,
      tracking_link: "https://invol.co/aff_m?offer_id=1001",
      commissions: [{ Commission: "2.80%" }],
    },
    {
      _id: "b",
      offer_id: 1002,
      tracking_link: "https://invol.co/aff_m?offer_id=1002",
      commissions: [{ Commission: "6.50%" }],
    },
  ]);

  assert.equal(report.mismatched_tracking_links.length, 0);
  assert.equal(report.shared_tracking_links.length, 0);
  assert.equal(isContaminated(report), false);
});

test("detectContamination > given one flat network rate across merchants > then reports it as CONTEXT, not contamination", () => {
  // A genuinely flat network-wide rate is legitimate. Identical commissions
  // alone must never be treated as proof, or the audit cries wolf.
  const report = detectContamination([
    {
      _id: "a",
      offer_id: 1001,
      tracking_link: "https://invol.co/aff_m?offer_id=1001",
      commissions: [{ Commission: "2.80%" }],
    },
    {
      _id: "b",
      offer_id: 1002,
      tracking_link: "https://invol.co/aff_m?offer_id=1002",
      commissions: [{ Commission: "2.80%" }],
    },
  ]);

  assert.equal(report.shared_commissions_groups.length, 1);
  assert.equal(report.shared_commissions_groups[0].offer_count, 2);
  assert.equal(isContaminated(report), false);
});

test("detectContamination > given the same offer duplicated > then does not report a shared link across one merchant", () => {
  const report = detectContamination([
    {
      _id: "a",
      offer_id: 1001,
      tracking_link: "https://invol.co/aff_m?aff_id=99",
      commissions: [{ Commission: "2.80%" }],
    },
    {
      _id: "a-dup",
      offer_id: 1001,
      tracking_link: "https://invol.co/aff_m?aff_id=99",
      commissions: [{ Commission: "2.80%" }],
    },
  ]);

  assert.equal(report.shared_tracking_links.length, 0);
  assert.equal(isContaminated(report), false);
});

// The DB-facing wiring, exercised with a stub collection so it needs no server.
// What matters: it must query ONLY source:'involve', and a database containing no
// Involve offers must come back INCONCLUSIVE rather than clean.
function stubDb(docs) {
  const calls = [];
  return {
    calls,
    collection(name) {
      return {
        find(filter, options) {
          calls.push({ name, filter, options });
          return { toArray: async () => docs };
        },
      };
    },
  };
}

test("audit > given the offers collection > then queries only source:'involve'", async () => {
  const db = stubDb([]);

  await audit(db);

  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0].name, "offers");
  assert.deepEqual(db.calls[0].filter.$or, [{ source: "involve" }, { source: null }, { source: { $exists: false } }]);
  // tracking_link and commissions are the fields the verdict rests on.
  assert.equal(db.calls[0].options.projection.tracking_link, 1);
  assert.equal(db.calls[0].options.projection.commissions, 1);
  assert.equal(db.calls[0].options.projection.offer_id, 1);
});

test("audit > given a database with no Involve offers > then INCONCLUSIVE, never clean", async () => {
  const report = await audit(stubDb([]));

  assert.equal(report.involve_offers_scanned, 0);
  assert.equal(scanIsInconclusive(report), true);
  assert.equal(isContaminated(report), false);
});

test("audit > given a contaminated document > then reports it through the DB path", async () => {
  const report = await audit(
    stubDb([
      {
        _id: "a",
        offer_id: 1001,
        offer_name_display: "Brand A",
        tracking_link: "https://invol.co/aff_m?offer_id=999",
        commissions: [{ Commission: "2.80%" }],
      },
    ]),
  );

  assert.equal(report.involve_offers_scanned, 1);
  assert.equal(scanIsInconclusive(report), false);
  assert.equal(isContaminated(report), true);
  assert.equal(report.mismatched_tracking_links[0].offer_id, 1001);
});

// ---------------------------------------------------------------------------
// Corrections forced by the real beta catalogue (2026-07-25, 262 offers).
//
// 1. The tracking_link's `offer_id=` parameter is Involve's MERCHANT id, not the
//    document's `offer_id`: 255/262 matched merchant_id, 0 matched offer_id.
//    Comparing against offer_id flagged 261/262 as contaminated and buried the 6
//    genuine cases in false positives.
// 2. Beta offers carry `source: null`, and the API treats that as Involve
//    (`offer.source ?? 'involve'`). A filter of {source:'involve'} matched
//    nothing, so the audit reported INCONCLUSIVE against a live catalogue.
// ---------------------------------------------------------------------------

test("detectContamination > given the link id equals the doc's merchant_id > then it is legitimate, not an anomaly", () => {
  // Poplook (MY): offer_id 85, merchant_id 170, link says offer_id=170. Correct.
  const report = detectContamination([
    {
      _id: "a",
      offer_id: 85,
      merchant_id: 170,
      offer_name_display: "Poplook (MY)",
      tracking_link: "https://invl.me/aff_m?offer_id=170&aff_id=23854",
      commissions: [{ Commission: "2.80%" }],
    },
  ]);

  assert.deepEqual(report.mismatched_tracking_links, []);
  assert.equal(isContaminated(report), false);
});

test("detectContamination > given a link id matching neither offer_id nor merchant_id > then flags it", () => {
  // Shopee: offer_id 5096, merchant_id 103942, but the link carries Poplook's 170.
  const report = detectContamination([
    {
      _id: "b",
      offer_id: 5096,
      merchant_id: 103942,
      offer_name_display: "Shopee",
      tracking_link: "https://invl.me/aff_m?offer_id=170&aff_id=23854",
      commissions: [{ Commission: "2.80%" }],
    },
  ]);

  assert.equal(report.mismatched_tracking_links.length, 1);
  assert.equal(report.mismatched_tracking_links[0].offer_id, 5096);
  assert.equal(
    report.mismatched_tracking_links[0].tracking_link_points_at_merchant_id,
    170,
  );
  assert.equal(isContaminated(report), true);
});

test("detectContamination > given the real beta shape > then finds exactly the 6 victims, not 261", () => {
  const legit = Array.from({ length: 20 }, (_, i) => ({
    _id: `ok${i}`,
    offer_id: 1000 + i,
    merchant_id: 100500 + i,
    offer_name_display: `Brand ${i}`,
    tracking_link: `https://invl.me/aff_m?offer_id=${100500 + i}&aff_id=23854`,
    commissions: [{ Commission: `${3 + i}%` }],
  }));
  const poplook = {
    _id: "pop",
    offer_id: 85,
    merchant_id: 170,
    offer_name_display: "Poplook (MY)",
    tracking_link: "https://invl.me/aff_m?offer_id=170&aff_id=23854",
    commissions: [{ Commission: "2.80%" }],
  };
  const victims = [5096, 5080, 5093, 5118, 5130, 5100].map((id, i) => ({
    _id: `v${id}`,
    offer_id: id,
    merchant_id: 103900 + i,
    offer_name_display: `Victim ${id}`,
    tracking_link: "https://invl.me/aff_m?offer_id=170&aff_id=23854",
    commissions: [{ Commission: "2.80%" }],
  }));

  const report = detectContamination([...legit, poplook, ...victims]);

  assert.equal(report.mismatched_tracking_links.length, 6);
  assert.deepEqual(
    report.mismatched_tracking_links.map((r) => r.offer_id).sort((a, b) => a - b),
    [5080, 5093, 5096, 5100, 5118, 5130],
  );
  // The legitimate owner of the foreign link id is named, so repair knows the source.
  assert.equal(report.mismatched_tracking_links[0].foreign_link_owner, "Poplook (MY)");
  assert.equal(isContaminated(report), true);
});
