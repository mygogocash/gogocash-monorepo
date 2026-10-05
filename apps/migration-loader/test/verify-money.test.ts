// I3, money exactness, in the D3 verify suite (#3022, plan section 0 I3), on
// PGlite. The base load is the clean #3029 synthetic archive plus synthetic
// money values: a usermycashbacks wallet whose balance holds NaN (canonical
// and with a payload), both infinities, an int64 past 2^53, a 17-digit
// double, 1e21, the smallest subnormal and doubles under a null and an
// unknown currency, with a -0 money copy; withdraws amounts under three
// users; and a rewardlist whose Mixed rewards (#3026) hold 0.125 at THB and
// at USD, an int32 and a string. Each test plants one change in a clone and
// checks that I3 reports it as its own value-free failure: a cell that
// differs from the archive double only past float precision (which I2,
// comparing doubles, cannot see), a non-canonical spelling, a NULL cell, a
// cleared or spurious -0 flag, a changed non-finite cell, a lost or spurious
// register row, sum drift from a swapped currency, a changed user and an
// extra child row, and a changed or NULL derived money copy, which no sum
// and no I2 comparison reads.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { archiveBytes, type ArchiveBlock } from "../../../packages/data-model/test/fixtures/archive-writer.ts";
import { validateContract } from "../../../packages/db/src/validate-contract.ts";
import { modelFor } from "../../../packages/data-model/src/transform/model.ts";
import {
  arr,
  double,
  doubleBits,
  int32,
  int64,
  nul,
  objectId,
  str,
  sub,
  doc,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { loadInputs } from "../src/inputs.ts";
import { loadArchive, type LoadReport } from "../src/load.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import { verifyLoad, type VerifyReport } from "../src/verify.ts";
import { moneyPlanOf, valueFailure } from "../src/verify-money.ts";
import {
  assertNoCanary,
  chunks,
  cleanDocs,
  EXPECT_DB,
  namespaces,
  REPO_ROOT,
  rowsOf,
  withField,
  type FixtureDoc,
} from "./support/loader-archive.ts";

const HMAC_ID = /^hmac:[0-9a-f]{64}$/;
const inputs = loadInputs({ registerStatus: "any" });
const scratch = mkdtempSync(join(tmpdir(), "loader-verify-money-"));

const WALLET_301 = "65100000000000000000012d";
const WALLET_302 = "65100000000000000000012e";
const EDGE_WALLET = "6510000000000000000003e7";
const WITHDRAW_201 = "6510000000000000000000c9";
const USER_99 = "651000000000000000000063";
const REWARDLIST = "65100000000000000000e002";
const BALANCE = "gogocash.usermycashbacks";
const REWARDS = "gogocash.rewardlists";

/** A synthetic wallet whose balance holds the money edge values; nothing here is real data. */
function edgeWallet(): FixtureDoc {
  const item = (i: string, ...fields: Uint8Array[]) => sub(i, ...fields);
  return {
    db: EXPECT_DB,
    collection: "usermycashbacks",
    raw: doc(
      objectId("_id", Buffer.from(EDGE_WALLET, "hex")),
      arr(
        "balance",
        (i) => item(i, doubleBits("amount", 0x7ff8000000000000n), str("currency", "USD")),
        (i) => item(i, doubleBits("amount", 0x7ff8000000000001n), str("currency", "USD")),
        (i) => item(i, double("amount", Number.POSITIVE_INFINITY), str("currency", "THB")),
        (i) => item(i, double("amount", Number.NEGATIVE_INFINITY), str("currency", "THB")),
        (i) => item(i, int64("amount", 2n ** 60n), str("currency", "USDT")),
        (i) => item(i, double("amount", 0.1 + 0.7), nul("currency")),
        (i) => item(i, double("amount", 123456789.12345679), str("currency", "XYZ")),
        (i) => item(i, double("amount", 1e21), str("currency", "THB")),
        (i) => item(i, double("amount", 5e-324), str("currency", "USD")),
        (i) => item(i, int32("amount", -7), str("currency", "THB")),
      ),
      sub("metadata", double("firstTimeBonusAmount", -0)),
      str("buyerId", "synthetic-buyerId-edge"),
    ),
  };
}

/**
 * A synthetic rewardlist: rewards.data[].reward is Mixed money, kept in
 * reward_ejson with a derived numeric (#3026). 0.125 is not exact at THB's
 * 2 places but is at USD's 6, so only the first is registered.
 */
function rewardList(): FixtureDoc {
  return {
    db: EXPECT_DB,
    collection: "rewardlists",
    raw: doc(
      objectId("_id", Buffer.from(REWARDLIST, "hex")),
      arr(
        "data",
        (i) => sub(i, int32("rank", 1), double("reward", 0.125), str("currency", "THB")),
        (i) => sub(i, int32("rank", 2), double("reward", 0.125), str("currency", "USD")),
        (i) => sub(i, int32("rank", 3), int32("reward", 5)),
        (i) => sub(i, int32("rank", 4), str("reward", "7")),
      ),
    ),
  };
}

/** The clean fixture with money amounts on three withdraws (three users), the edge wallet and the rewardlist. */
function moneyDocs(): FixtureDoc[] {
  const amounts: Record<string, Uint8Array> = {
    [WITHDRAW_201]: double("amount_total", 12.34),
    "6510000000000000000000ca": int64("amount_total", 250n),
    "6510000000000000000000cb": double("amount_net", 12.5),
  };
  const docs = cleanDocs().map((item) => {
    if (item.db !== EXPECT_DB || item.collection !== "withdraws") return item;
    const id = rowsOf(item).rows.parent.cells.id;
    const extra = typeof id === "string" ? amounts[id] : undefined;
    return extra === undefined ? item : { ...item, raw: withField(item.raw, extra) };
  });
  return [...docs, edgeWallet(), rewardList()];
}

const ID_META = JSON.stringify({
  options: {},
  indexes: [{ v: { $numberInt: "2" }, key: { _id: { $numberInt: "1" } }, name: "_id_" }],
});

/** A mongodump archive of `docs` under the fixture's prelude plus rewardlists. */
function archiveWithRewards(docs: readonly FixtureDoc[]): Uint8Array {
  const prelude = [
    ...namespaces(),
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

const archive = archiveWithRewards(moneyDocs());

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

function tableOf(ns: string, suffix: string): string {
  const entry = loadReport.namespaces.find((found) => found.ns === ns);
  assert.ok(entry, `${ns} reported`);
  const table = Object.keys(entry.rows).find((name) => name.endsWith(`.${suffix}`));
  assert.ok(table, `${ns} has ${suffix}`);
  const at = table.indexOf(".");
  return `"${table.slice(0, at)}"."${table.slice(at + 1)}"`;
}

const balance = () => tableOf(BALANCE, "usermycashbacks__balance");
const wallets = () => tableOf(BALANCE, "usermycashbacks");
const withdraws = () => tableOf("gogocash.withdraws", "withdraws");
const rewardRows = () => tableOf(REWARDS, "rewardlists__data");

/** Values that must never reach a report. */
const VALUE_TEXTS = [
  "0.30000000000000004",
  "300000000000000044",
  "12.34",
  "1152921504606846976",
  "123456789.12345679",
  "0.125",
];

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
    for (const value of VALUE_TEXTS) assert.ok(!text.includes(value), "the report carries no money value");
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

/** I3's sample as (ns, path, kind), sorted, ids checked to be HMACs. */
function i3Entries(report: VerifyReport) {
  const i3 = check(report, "I3");
  for (const entry of i3.sample) assert.match(entry.id ?? "", HMAC_ID, `${entry.kind} has an HMAC id`);
  return i3.sample
    .map(({ ns, path, kind }) => ({ ns, path, kind }))
    .sort((a, b) => `${a.ns}|${a.path}|${a.kind}`.localeCompare(`${b.ns}|${b.path}|${b.kind}`));
}

/** The balance row of a wallet at an ordinal, as a WHERE clause. */
const row = (wallet: string, ordinal: number) => `parent_id = '${wallet}' AND ordinal = ${ordinal}`;

test("a clean load with the money edge values verifies I3 PASS, every value compared and every register row claimed", async () => {
  const report = await verifyAfter();
  const i3 = check(report, "I3");
  assert.equal(i3.result, "PASS", JSON.stringify(i3.sample));
  assert.equal(i3.reason, null);
  assert.equal(i3.failures, 0);
  assert.deepEqual(i3.sample, []);
  // The fixture's 3 balance values and 1 copy, the edge wallet's 10 balance
  // values and 1 copy, the 3 withdraws amounts, and the rewardlist's 3
  // numeric rewards (its string reward is I2's).
  assert.equal(i3.values, 21);
  for (const id of ["I1", "I2", "I7"]) assert.equal(check(report, id).result, "PASS", id);
  assert.equal(report.result, "PASS");
});

test("a cell that differs from the archive double only past float precision fails I3 per value and per sum, while I2 passes", async () => {
  // Number('0.300000000000000044') is the archive's 0.1 + 0.2: a float
  // comparison calls them equal; the exact decimals are not.
  const report = await verifyAfter(async (db) => {
    await db.exec(`UPDATE ${balance()} SET amount = '0.300000000000000044' WHERE ${row(WALLET_301, 0)}`);
  });
  assert.equal(check(report, "I2").result, "PASS", "I2 compares doubles and cannot see it");
  assert.equal(check(report, "I3").result, "FAIL");
  assert.deepEqual(i3Entries(report), [
    { ns: BALANCE, path: "balance.*.amount", kind: "sum" },
    { ns: BALANCE, path: "balance[0].amount", kind: "value" },
  ]);
  assert.equal(check(report, "I3").failures, 2);
  assert.equal(report.result, "FAIL");
});

test("the same value spelled with a trailing zero is not-canonical, and no sum moves", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(`UPDATE ${balance()} SET amount = '0.300000000000000040' WHERE ${row(WALLET_301, 0)}`);
  });
  assert.equal(check(report, "I2").result, "PASS");
  assert.deepEqual(i3Entries(report), [{ ns: BALANCE, path: "balance[0].amount", kind: "not-canonical" }]);
});

test("a money double whose numeric cell is NULL fails closed as not-in-numeric, and its sum moves", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(`UPDATE ${balance()} SET amount = NULL WHERE ${row(WALLET_301, 0)}`);
  });
  assert.deepEqual(i3Entries(report), [
    { ns: BALANCE, path: "balance.*.amount", kind: "sum" },
    { ns: BALANCE, path: "balance[0].amount", kind: "not-in-numeric" },
  ]);
});

test("a cleared -0 flag and a flag on a value that is not -0 are both neg-zero", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `UPDATE ${balance()} SET amount_neg_zero = NULL WHERE ${row(WALLET_301, 1)};
       UPDATE ${balance()} SET amount_neg_zero = true WHERE ${row(WALLET_302, 0)};`,
    );
  });
  assert.deepEqual(i3Entries(report), [
    { ns: BALANCE, path: "balance[0].amount", kind: "neg-zero" },
    { ns: BALANCE, path: "balance[1].amount", kind: "neg-zero" },
  ]);
});

test("a NaN cell changed to a number is non-finite", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(`UPDATE ${balance()} SET amount = '0' WHERE ${row(EDGE_WALLET, 0)}`);
  });
  assert.deepEqual(i3Entries(report), [{ ns: BALANCE, path: "balance[0].amount", kind: "non-finite" }]);
});

test("a swapped currency moves the money between two sums, with no per-value failure", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(`UPDATE ${balance()} SET currency = 'USD' WHERE ${row(WALLET_301, 0)}`);
  });
  assert.deepEqual(i3Entries(report), [
    { ns: BALANCE, path: "balance.*.amount", kind: "sum" },
    { ns: BALANCE, path: "balance.*.amount", kind: "sum" },
  ]);
  const ids = check(report, "I3").sample.map((entry) => entry.id);
  assert.notEqual(ids[0], ids[1], "one id per group");
});

test("a withdraws row moved to another user moves its amount between two user sums", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `UPDATE ${withdraws()} SET user_id_ejson = '{"$oid":"${USER_99}"}', user_id = '{"$oid":"${USER_99}"}'
        WHERE id = '${WITHDRAW_201}'`,
    );
  });
  assert.equal(check(report, "I2").result, "FAIL");
  assert.deepEqual(i3Entries(report), [
    { ns: "gogocash.withdraws", path: "amount_total", kind: "sum" },
    { ns: "gogocash.withdraws", path: "amount_total", kind: "sum" },
  ]);
});

test("an extra child row under a matched wallet is a sum drift that no per-value check sees", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `INSERT INTO ${balance()} (parent_id, ordinal, amount__t, amount, _null_present)
       VALUES ('${WALLET_302}', 1, 16, '3', '{}')`,
    );
  });
  assert.deepEqual(i3Entries(report), [{ ns: BALANCE, path: "balance.*.amount", kind: "sum" }]);
  assert.equal(check(report, "I1").result, "FAIL");
});

test("the register: a lost anomaly row is anomaly-missing, a spurious one anomaly-extra, changed bits anomaly-bits", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `DELETE FROM "sync"."money_conversion_anomalies" WHERE _id = '${WALLET_301}' AND path = 'balance.0.amount';
       INSERT INTO "sync"."money_conversion_anomalies" (collection, _id, path, f8_bits, shortest_decimal)
         VALUES ('usermycashbacks', '${WALLET_302}', 'balance.0.amount', 0, '0'),
                ('no_such_collection', 'x', 'amount', 0, '0');
       UPDATE "sync"."money_conversion_anomalies" SET f8_bits = f8_bits + 1
        WHERE _id = '${EDGE_WALLET}' AND path = 'balance.2.amount';`,
    );
  });
  assert.deepEqual(i3Entries(report), [
    { ns: "*", path: "sync.money_conversion_anomalies", kind: "anomaly-extra" },
    { ns: BALANCE, path: "balance[0].amount", kind: "anomaly-missing" },
    { ns: BALANCE, path: "balance[2].amount", kind: "anomaly-bits" },
    { ns: BALANCE, path: "sync.money_conversion_anomalies", kind: "anomaly-extra" },
  ]);
});

test("rewardlists data.*.reward, Mixed money: a changed derived numeric is a value failure and a NULL one not-in-numeric, which I2 and the sums cannot see", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `UPDATE ${rewardRows()} SET reward = '0.13' WHERE ${row(REWARDLIST, 0)};
       UPDATE ${rewardRows()} SET reward = NULL WHERE ${row(REWARDLIST, 2)};`,
    );
  });
  // The ejson stays authoritative (#3026): toMongo, and so I2, read it.
  assert.equal(check(report, "I2").result, "PASS");
  assert.deepEqual(i3Entries(report), [
    { ns: REWARDS, path: "data[0].reward", kind: "value" },
    { ns: REWARDS, path: "data[2].reward", kind: "not-in-numeric" },
  ]);
  assert.equal(report.result, "FAIL");
});

test("rewardlists data.*.reward: the register row is read at the currency beside the reward", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `DELETE FROM "sync"."money_conversion_anomalies" WHERE _id = '${REWARDLIST}' AND path = 'data.0.reward';
       INSERT INTO "sync"."money_conversion_anomalies" (collection, _id, path, f8_bits, shortest_decimal)
         VALUES ('rewardlists', '${REWARDLIST}', 'data.1.reward', 0, '0');`,
    );
  });
  // 0.125 at THB has lost its row; at USD it is exact, so its row is extra.
  assert.deepEqual(i3Entries(report), [
    { ns: REWARDS, path: "data[0].reward", kind: "anomaly-missing" },
    { ns: REWARDS, path: "sync.money_conversion_anomalies", kind: "anomaly-extra" },
  ]);
});

test("usermycashbacks metadata.firstTimeBonusAmount: a changed derived copy is a value failure, which I2 and the sums cannot see", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(`UPDATE ${wallets()} SET "metadata__firstTimeBonusAmount" = '1' WHERE id = '${EDGE_WALLET}'`);
  });
  assert.equal(check(report, "I2").result, "PASS");
  assert.deepEqual(i3Entries(report), [{ ns: BALANCE, path: "metadata.firstTimeBonusAmount", kind: "value" }]);
});

test("the per-value rules on cells the fixture cannot reach: integer columns, specials and flags", () => {
  const place = { column: "c", negZero: "c_neg_zero" };
  const int = (integer: bigint) => ({ type: 0x12, bits: null, integer });
  const dbl = (value: number) => {
    const view = new DataView(new ArrayBuffer(8));
    view.setFloat64(0, value);
    return { type: 0x01, bits: view.getBigUint64(0), integer: null };
  };
  assert.equal(valueFailure(int(5n), place, { c: 5 }), null);
  assert.equal(valueFailure(int(2n ** 60n), place, { c: 2n ** 60n }), null);
  assert.equal(valueFailure(int(5n), place, { c: 6 }), "value");
  assert.equal(valueFailure(int(5n), place, { c: "5.0" }), "not-canonical");
  assert.equal(valueFailure(int(5n), place, undefined), "not-in-numeric");
  assert.equal(valueFailure(dbl(Number.POSITIVE_INFINITY), place, { c: "Infinity" }), null);
  assert.equal(valueFailure(dbl(Number.POSITIVE_INFINITY), place, { c: "-Infinity" }), "non-finite");
  assert.equal(valueFailure(dbl(Number.NaN), place, { c: null }), null);
  assert.equal(valueFailure(dbl(Number.NaN), place, { c: "NaN", c_neg_zero: true }), "neg-zero");
  assert.equal(valueFailure(dbl(-0), { column: "c", negZero: null }, { c: "0" }), null, "a copy has no flag");
  assert.equal(valueFailure(dbl(-0), place, { c: "0", c_neg_zero: true }), null);
  assert.equal(valueFailure(dbl(-0), place, { c: "0" }), "neg-zero");
  assert.equal(valueFailure(dbl(0), place, { c: "0", c_neg_zero: true }), "neg-zero");
  assert.equal(valueFailure(dbl(0.1), place, { c: "garbage" }), "value");
});

test("every committed code contract's money layout is one I3 can read", () => {
  const dir = join(REPO_ROOT, "packages/db/contracts/code");
  let planned = 0;
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort()) {
    const checked = validateContract(JSON.parse(readFileSync(join(dir, name), "utf8")));
    assert.ok(checked.ok, name);
    if (checked.contract.collection_disposition === "exclude-ephemeral") continue;
    const plan = moneyPlanOf(modelFor(checked.contract));
    if (plan !== null) planned += 1;
  }
  assert.ok(planned >= 30, "the money contracts are planned");
  const contract = (collection: string) => {
    const checked = validateContract(
      JSON.parse(readFileSync(join(dir, `${collection}.json`), "utf8")),
    );
    assert.ok(checked.ok);
    return modelFor(checked.contract);
  };
  assert.equal(moneyPlanOf(contract("usermycashbacks"))?.userSlot, null, "a wallet groups by its own document");
  assert.equal(moneyPlanOf(contract("withdraws"))?.userSlot?.name, "user_id");
  assert.equal(moneyPlanOf(contract("referralpayouts"))?.userSlot?.name, "referrer_id");
  // A Mixed money leaf's derived numeric is a copy of the slot's own value,
  // read at the currency beside it (#3026).
  const rewards = moneyPlanOf(contract("rewardlists"));
  const reward = rewards?.childrenByTable.get("rewardlists__data")?.byName.get("reward")?.[0];
  assert.deepEqual(
    reward && { column: reward.column, copy: reward.copy, below: reward.below, currency: reward.rule.currency },
    { column: "reward", copy: true, below: [], currency: ["currency"] },
  );
});
