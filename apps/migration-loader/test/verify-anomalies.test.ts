// The anomaly reconciliation in the D3 verify suite (#3022, plan section 6
// step 3), on PGlite: the census money rules against the toPg anomaly
// register, under the founder decisions on #3022 of 2026-10-04. The base
// load is the clean #3029 synthetic archive plus synthetic money documents:
//   - a usermycashbacks wallet whose balance holds doubles not exact at THB
//     scale in each residue class (0.1 + 0.2, 0.000000005, 1.005), one not
//     exact at USD scale, -0, NaN, +Infinity, a Decimal128 NaN and a numeric
//     string with too many fraction digits. Every currency there is one the
//     census and toPg read at one scale, so the path is compared exactly;
//   - four withdraws whose amount_total currency is missing, unrecognised,
//     a space and case variant of THB, and THB: three rows the census and
//     toPg judge at different scales, so the path is bounded; and a fifth
//     with a whole amount and no currency, which is exact at every scale and
//     so does not loosen the bound;
//   - a conversion whose catalog_max_cap is in VND, a market currency whose
//     census scale (0) is not toPg's (6);
//   - a rewardlist whose Mixed reward, not exact at USD scale, the codec
//     copies to its derived numeric and registers (#3026).
// A clean load passes; each test then changes a clone of the target and
// checks the value-free (namespace, path, kind) failures.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { archiveBytes, type ArchiveBlock } from "../../../packages/data-model/test/fixtures/archive-writer.ts";
import {
  arr,
  decimal128,
  double,
  doubleBits,
  doc,
  objectId,
  str,
  sub,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { modelFor } from "../../../packages/data-model/src/transform/model.ts";
import { toPg } from "../../../packages/data-model/src/transform/to-pg.ts";
import { MONEY_FIELDS } from "../../../scripts/migration/lib/money-rules.mjs";
import { loadInputs } from "../src/inputs.ts";
import { loadArchive, type LoadReport } from "../src/load.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import { verifyLoad, type VerifyReport } from "../src/verify.ts";
import { registeredMoney } from "../src/verify-anomalies.ts";
import { assertNoCanary, chunks, cleanDocs, EXPECT_DB, namespaces, type FixtureDoc } from "./support/loader-archive.ts";

const inputs = loadInputs({ registerStatus: "any" });
const scratch = mkdtempSync(join(tmpdir(), "loader-verify-anomalies-"));

const WALLET = "65100000000000000000a001";
const WITHDRAWS = [
  "65100000000000000000d001",
  "65100000000000000000d002",
  "65100000000000000000d003",
  "65100000000000000000d004",
  "65100000000000000000d005",
];
const CONVERSION = "65100000000000000000c001";
const REWARDLIST = "65100000000000000000e001";
const BALANCE = "gogocash.usermycashbacks";
const WITHDRAW_NS = "gogocash.withdraws";
const REGISTER = '"sync"."money_conversion_anomalies"';
const REGISTER_NAME = "sync.money_conversion_anomalies";

/** Values and planted names that must never reach a report. */
const VALUE_TEXTS = [
  "0.30000000000000004",
  "0.000000005",
  "1.005",
  "0.123456789",
  "0.7999999999999999",
  "123456789.12345679",
  "12.345",
  "0.1234567",
  " thb",
  "XYZ",
  "VND",
  "synthetic-secret-name",
  "synthetic-no-such-collection",
  "synthetic-bogus-class",
];

/** A Decimal128 NaN: combination field 11111, little-endian. */
const DECIMAL_NAN = Uint8Array.from([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x7c]);
const oid = (hex: string) => Uint8Array.from(Buffer.from(hex, "hex"));

const ID_META = JSON.stringify({
  options: {},
  indexes: [{ v: { $numberInt: "2" }, key: { _id: { $numberInt: "1" } }, name: "_id_" }],
});

/** The clean fixture plus the money documents, every one synthetic. */
function anomalyDocs(): FixtureDoc[] {
  const at = (collection: string, ...elements: Uint8Array[]): FixtureDoc => ({ db: EXPECT_DB, collection, raw: doc(...elements) });
  const item = (i: string, amount: Uint8Array, currency: string) => sub(i, amount, str("currency", currency));
  return [
    ...cleanDocs(),
    at(
      "usermycashbacks",
      objectId("_id", oid(WALLET)),
      arr(
        "balance",
        (i) => item(i, double("amount", 0.1 + 0.2), "THB"),
        (i) => item(i, double("amount", 0.000000005), "THB"),
        (i) => item(i, double("amount", 1.005), "THB"),
        (i) => item(i, double("amount", -0), "THB"),
        (i) => item(i, doubleBits("amount", 0x7ff8000000000000n), "THB"),
        (i) => item(i, double("amount", Number.POSITIVE_INFINITY), "USD"),
        (i) => item(i, decimal128("amount", DECIMAL_NAN), "THB"),
        (i) => item(i, str("amount", "0.125"), "THB"),
        (i) => item(i, double("amount", 0.123456789), "USD"),
      ),
      str("buyerId", "synthetic-buyerId-anomalies"),
    ),
    at("withdraws", objectId("_id", oid(WITHDRAWS[0]!)), double("amount_total", 0.1 + 0.7)),
    at("withdraws", objectId("_id", oid(WITHDRAWS[1]!)), double("amount_total", 123456789.12345679), str("currency", "XYZ")),
    at("withdraws", objectId("_id", oid(WITHDRAWS[2]!)), double("amount_total", 1.005), str("currency", " thb")),
    at("withdraws", objectId("_id", oid(WITHDRAWS[3]!)), double("amount_total", 12.345), str("currency", "THB")),
    at("withdraws", objectId("_id", oid(WITHDRAWS[4]!)), double("amount_total", 250)),
    at("conversions", objectId("_id", oid(CONVERSION)), double("catalog_max_cap", 1.5), str("catalog_currency", "VND")),
    at(
      "rewardlists",
      objectId("_id", oid(REWARDLIST)),
      arr("data", (i) => sub(i, double("reward", 0.1234567), str("currency", "USD"))),
    ),
  ];
}

/** A mongodump archive of `docs` under the fixture's prelude plus conversions and rewardlists. */
function archiveWithMoney(docs: readonly FixtureDoc[]): Uint8Array {
  const prelude = [
    ...namespaces(),
    { db: EXPECT_DB, collection: "conversions", type: "collection", metadata: ID_META },
    { db: EXPECT_DB, collection: "rewardlists", type: "collection", metadata: ID_META },
  ];
  const byNs = new Map<string, Uint8Array[]>();
  for (const entry of docs) {
    const key = `${entry.db}.${entry.collection}`;
    byNs.set(key, [...(byNs.get(key) ?? []), entry.raw]);
  }
  const blocks: ArchiveBlock[] = [];
  for (const { db, collection } of prelude) {
    const body = byNs.get(`${db}.${collection}`);
    if (body !== undefined) blocks.push({ db, collection, docs: body });
  }
  for (const { db, collection, type } of prelude) {
    if (type !== "view") blocks.push({ db, collection, eof: true });
  }
  return archiveBytes({ serverVersion: "8.0.28", namespaces: prelude, blocks });
}

const archive = archiveWithMoney(anomalyDocs());

let base: PGlite;
let loadReport: LoadReport;

test.before(async () => {
  base = new PGlite();
  const port = await pglitePort({ db: base });
  loadReport = await loadArchive({
    archive: chunks(archive),
    port,
    contracts: inputs.contracts,
    domains: inputs.domains,
    register: inputs.register,
    expectDb: EXPECT_DB,
    spoolDir: mkdtempSync(join(scratch, "load-")),
    runKey: randomBytes(32),
    scope: "present",
  });
  await port.close();
  assert.equal(loadReport.result, "PASS", JSON.stringify(loadReport.failure));
});

test.after(async () => {
  await base?.close();
  rmSync(scratch, { recursive: true, force: true });
});

async function verifyAfter(plant?: (db: PGlite) => Promise<void>): Promise<VerifyReport> {
  const db = (await base.clone()) as PGlite;
  try {
    if (plant !== undefined) await plant(db);
    const port = await pglitePort({ db });
    const verified = await verifyLoad({
      archive: chunks(archive),
      port,
      contracts: inputs.contracts,
      domains: inputs.domains,
      register: inputs.register,
      expectDb: EXPECT_DB,
      spoolDir: mkdtempSync(join(scratch, "verify-")),
      runKey: randomBytes(32),
      loadReport,
      scope: "present",
    });
    await port.close();
    const text = JSON.stringify(verified);
    assertNoCanary(text, "the verify report");
    for (const value of VALUE_TEXTS) assert.ok(!text.includes(value), "the report carries no money value or planted name");
    return verified;
  } finally {
    await db.close();
  }
}

const check = (report: VerifyReport, id: string) => {
  const found = report.checks.find((entry) => entry.id === id);
  assert.ok(found, `check ${id}`);
  return found;
};

/** The anomalies sample as (ns, path, kind), sorted; every id is null. */
function anomalyEntries(report: VerifyReport) {
  const anomalies = check(report, "anomalies");
  for (const entry of anomalies.sample) assert.equal(entry.id, null, "an anomalies entry names no document");
  return anomalies.sample
    .map(({ ns, path, kind }) => ({ ns, path, kind }))
    .sort((a, b) => `${a.ns}|${a.path}|${a.kind}`.localeCompare(`${b.ns}|${b.path}|${b.kind}`));
}

const i3Kinds = (report: VerifyReport) => check(report, "I3").sample.map((entry) => entry.kind).sort();

/** The register row of the planted wallet's balance element `ordinal`. */
const walletRow = (ordinal: number) => `collection = 'usermycashbacks' AND _id = '${WALLET}' AND path = 'balance.${ordinal}.amount'`;

test("a clean load reconciles the register with the census money rules: exact where judged, bounded where not", async () => {
  const report = await verifyAfter();
  const anomalies = check(report, "anomalies");
  assert.equal(anomalies.result, "PASS", JSON.stringify(anomalies.sample));
  assert.equal(anomalies.reason, null);
  assert.equal(anomalies.failures, 0);
  assert.equal(anomalies.oracle, "census-evaluator");
  // The register: the wallet's 0.1 + 0.2, 0.000000005, 1.005, 0.123456789,
  // NaN and +Infinity, the fixture wallet's 0.1 + 0.2, three withdraws (no
  // currency read as THB, XYZ at the contract's scale, THB) and the
  // rewardlist's reward. The census, on the compared paths: the same balance
  // rows (its Decimal128 NaN taken off) plus the THB variant and THB
  // withdraws, the VND cap and the reward. The paths are the inventory's
  // withdraws (17), usermycashbacks (2), conversions (12) and rewardlists (1)
  // fields; since #3026 none is untyped. #3106 added conversions.terms_max_cap.
  assert.deepEqual(anomalies.reconciliation, {
    paths: 32,
    register_rows: 11,
    census_rows: 11,
    currency_unjudged: 4,
    untyped: 0,
  });
  for (const id of ["I1", "I2", "I3", "I6", "I7", "orphans"]) assert.equal(check(report, id).result, "PASS", id);
  assert.equal(report.result, "PASS");
});

test("a lost register row on an exactly compared path fails anomalies with its class, along with I3's anomaly-missing", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(`DELETE FROM ${REGISTER} WHERE ${walletRow(0)}`);
  });
  assert.deepEqual(anomalyEntries(report), [{ ns: BALANCE, path: "/balance/*/amount", kind: "le_1e_7" }]);
  assert.equal(check(report, "anomalies").failures, 1);
  assert.deepEqual(i3Kinds(report), ["anomaly-missing"]);
  assert.equal(report.result, "FAIL");
});

test("a register row with a changed residue_class fails anomalies on both classes, which I3 does not compare", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(`UPDATE ${REGISTER} SET residue_class = 'le_1e_7' WHERE ${walletRow(2)}`);
  });
  assert.deepEqual(anomalyEntries(report), [
    { ns: BALANCE, path: "/balance/*/amount", kind: "gt_1e_6" },
    { ns: BALANCE, path: "/balance/*/amount", kind: "le_1e_7" },
  ]);
  assert.equal(check(report, "anomalies").failures, 1);
  assert.equal(check(report, "I3").result, "PASS", "I3 checks the row's bits, not its class");
});

test("a NaN row given a residue_class moves the non-finite count", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(`UPDATE ${REGISTER} SET residue_class = 'le_1e_6' WHERE ${walletRow(4)}`);
  });
  assert.deepEqual(anomalyEntries(report), [
    { ns: BALANCE, path: "/balance/*/amount", kind: "le_1e_6" },
    { ns: BALANCE, path: "/balance/*/amount", kind: "non-finite" },
  ]);
});

test("on a bounded path a change within the currency-unjudged rows passes anomalies, and I3 still fails the lost row", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(`DELETE FROM ${REGISTER} WHERE collection = 'withdraws' AND _id = '${WITHDRAWS[0]}'`);
  });
  assert.equal(check(report, "anomalies").result, "PASS", JSON.stringify(check(report, "anomalies").sample));
  assert.deepEqual(i3Kinds(report), ["anomaly-missing"]);
  assert.equal(report.result, "FAIL");
});

test("on a bounded path more rows than the currency-unjudged count fail the class and the total", async () => {
  const report = await verifyAfter(async (db) => {
    const rows = [1, 2, 3, 4].map((n) => `('withdraws', 'synthetic-extra-${n}', 'amount_total', 0, '0', 0, 'gt_1e_6')`);
    await db.exec(
      `INSERT INTO ${REGISTER} (collection, _id, path, f8_bits, shortest_decimal, proposed_minor, residue_class)
       VALUES ${rows.join(", ")}`,
    );
  });
  assert.deepEqual(anomalyEntries(report), [
    { ns: WITHDRAW_NS, path: "/amount_total", kind: "gt_1e_6:unjudged-bound" },
    { ns: WITHDRAW_NS, path: "/amount_total", kind: "total:unjudged-bound" },
  ]);
  assert.equal(check(report, "anomalies").failures, 1);
});

test("a register row on a path no compared census field claims is register-only, named only by a declared path", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `INSERT INTO ${REGISTER} (collection, _id, path, f8_bits, shortest_decimal, residue_class) VALUES
         ('usermycashbacks', 'x1', 'balance.0.synthetic-secret-name', 0, '0', 'gt_1e_6'),
         ('synthetic-no-such-collection', 'x2', 'amount', 0, '0', 'gt_1e_6'),
         ('rewardlists', '${REWARDLIST}', 'name', 0, '0', 'gt_1e_6')`,
    );
  });
  assert.deepEqual(anomalyEntries(report), [
    { ns: "*", path: REGISTER_NAME, kind: "register-only" },
    { ns: "gogocash.rewardlists", path: "/name", kind: "register-only" },
    { ns: BALANCE, path: REGISTER_NAME, kind: "register-only" },
  ]);
  assert.equal(check(report, "anomalies").failures, 3);
});

test("a residue_class outside the register's classes fails closed without printing it", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `ALTER TABLE ${REGISTER} DROP CONSTRAINT IF EXISTS money_conversion_anomalies_residue_class_check;
       UPDATE ${REGISTER} SET residue_class = 'synthetic-bogus-class' WHERE ${walletRow(1)}`,
    );
  });
  assert.deepEqual(anomalyEntries(report), [
    { ns: BALANCE, path: "/balance/*/amount", kind: "le_1e_6" },
    { ns: BALANCE, path: "/balance/*/amount", kind: "unknown-class" },
  ]);
});

test("every committed code contract registers an inexact money double exactly where registeredMoney says, and reads its currency beside it", () => {
  const contracts = new Map(inputs.contracts.map((contract) => [contract.namespace.collection, contract]));
  const inexact = 0.1234567; // seven fraction digits: not exact at any asset scale
  let untyped = 0;
  for (const field of MONEY_FIELDS as readonly { collection: string; segments: readonly string[]; currencySegments: readonly string[] | null }[]) {
    const contract = contracts.get(field.collection);
    assert.ok(contract, `${field.collection} has a code contract`);
    const model = modelFor(contract);
    const registered = registeredMoney(model).get(field.segments.join("."));
    const currency = field.currencySegments?.at(-1) ?? null;
    // The value at the inventory path, with its currency beside it.
    const build = (segments: readonly string[]): Uint8Array[] => {
      const [head, ...rest] = segments;
      const beside = currency !== null && rest.length === 0 ? [str(currency, "USD")] : [];
      if (rest.length === 0) return [double(head!, inexact), ...beside];
      if (rest[0] === "*") {
        const below = rest.slice(1);
        return below.length === 0
          ? [arr(head!, (i) => double(i, inexact))]
          : [arr(head!, (i) => sub(i, ...build(below)))];
      }
      return [sub(head!, ...build(rest))];
    };
    const raw = doc(objectId("_id", oid("651000000000000000000001")), ...build(field.segments));
    const rows = toPg(model, raw);
    assert.equal(rows.anomalies.length, registered === undefined ? 0 : 1, `${field.collection}.${field.segments.join(".")}`);
    if (registered === undefined) {
      untyped += 1;
      continue;
    }
    if (currency !== null) {
      assert.equal(registered.copy, false, `${field.collection}.${field.segments.join(".")} is no copy`);
      assert.equal(registered.rule.currencyFromRoot, false);
      assert.deepEqual(registered.rule.currency, [currency]);
    }
  }
  // Every inventory money path has a numeric cell since #3026: rewardlists
  // data.*.reward, which is 'mixed', through the derived numeric beside its
  // ejson, read at the currency beside it.
  assert.equal(untyped, 0);
});
