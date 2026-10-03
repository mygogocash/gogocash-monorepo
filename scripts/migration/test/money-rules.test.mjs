// Scan 8, money part (#3029, plan §3): the money-audit rules of
// apps/api/scripts/audit-money-precision.ts, ported onto raw BSON, with
// not_exact_at_scale taken from @gogocash/money's shortest decimal
// (scale(shortest_decimal(v)) > asset scale), negative_zero,
// non_canonical_numeric_string and residue buckets <= 1e-7, <= 1e-6, > 1e-6.
// Every expectation is counted by hand from the documents below, and no
// value (a canary amount, a currency text, a string) may reach any output.
import assert from "node:assert/strict";
import test from "node:test";

import {
  arr,
  bool,
  decimal128,
  doc,
  double,
  doubleBits,
  int32,
  int64,
  nul,
  objectId,
  str,
  sub,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";

import { SCANS, censusFromArchive } from "../census.mjs";
import { createCensus } from "../lib/engine.mjs";
import { MONEY_FIELDS, moneyRulesScan } from "../lib/money-rules.mjs";
import { renderReport } from "../lib/reporter.mjs";
import { pointerOf } from "../lib/walker.mjs";
import {
  CANARIES,
  FIXTURE_DB,
  fixtureArchive,
} from "./fixtures/synthetic-archive-writer.mjs";

const RUN_KEY = new Uint8Array(32).fill(5);

async function* once(bytes) {
  yield bytes;
}

let nextId = 1;
const id = () =>
  objectId(
    "_id",
    Uint8Array.from([0x6a, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, nextId++]),
  );

/** Little-endian Decimal128 bytes from the low and high 64-bit words. */
function decimalBytes(low, high) {
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  view.setBigUint64(0, low, true);
  view.setBigUint64(8, high, true);
  return bytes;
}
const DECIMAL_1_50 = decimalBytes(150n, (6176n - 2n) << 49n);
const DECIMAL_NAN = decimalBytes(0n, 0x7c00000000000000n);

/** Values planted below that must never reach a census output. */
const MONEY_CANARIES = [
  "canary-amount-text",
  "XYZ-canary",
  "canary-not-an-array",
  "987654.321",
  "98765432",
  "0.30000000000000004",
  "1.000000005",
  "12.345",
  "12.30",
  "1.50",
];

function run(ns, docs) {
  const census = createCensus({ runKey: RUN_KEY, scans: [moneyRulesScan] });
  for (const raw of docs) census.push(ns, raw);
  return census.finish();
}

function field(result, ns, pointer) {
  const entry = result.sections.money.namespaces.find((n) => n.ns === ns);
  assert.ok(entry, `no money census for ${ns}`);
  const found = entry.fields.find((f) => pointerOf(f.path) === pointer);
  assert.ok(found, `no money field ${pointer} in ${ns}`);
  return found;
}

function assertNoLeak(result, canaries) {
  assert.ok(
    result.sections.money.namespaces.length > 0,
    "the money scan reported nothing",
  );
  const { json, markdown } = renderReport(result);
  for (const canary of canaries) {
    assert.ok(!json.includes(canary), `census.json leaked ${canary}`);
    assert.ok(!markdown.includes(canary), `census.md leaked ${canary}`);
  }
}

const counters = (overrides) => ({
  rows: 0,
  container_empty: 0,
  container_not_array: 0,
  missing: 0,
  null: 0,
  other: 0,
  numeric_string: 0,
  non_canonical_numeric_string: 0,
  nan: 0,
  infinity: 0,
  negative_zero: 0,
  negative: 0,
  zero: 0,
  not_exact_at_scale: 0,
  scale_unchecked: 0,
  beyond_safe_integer: 0,
  exceeds_numeric_78: 0,
  currency_missing: 0,
  currency_unrecognized: 0,
  ...overrides,
});

const COUNTER_KEYS = Object.keys(counters({}));
const countersOf = (f) =>
  Object.fromEntries(COUNTER_KEYS.map((key) => [key, f[key]]));
const valueScale = (overrides) => ({
  scale_0: 0,
  scale_1: 0,
  scale_2: 0,
  scale_3_6: 0,
  scale_gt_6: 0,
  ...overrides,
});
const residue = (overrides) => ({
  le_1e_7: 0,
  le_1e_6: 0,
  gt_1e_6: 0,
  ...overrides,
});

// ── The synthetic archive (shared with every other census test) ──────────

const fixture = await censusFromArchive(once(fixtureArchive()), {
  runKey: RUN_KEY,
  expectedDatabases: [FIXTURE_DB],
  scans: SCANS,
});

test("the fixture's 0.1 + 0.2 THB balance is not exact at scale, in the <= 1e-7 bucket", () => {
  const amount = field(
    fixture,
    `${FIXTURE_DB}.usermycashbacks`,
    "/balance/*/amount",
  );
  assert.equal(amount.asset_scale, "by-field");
  assert.deepEqual(amount.currency_path, ["balance", "*", "currency"]);
  assert.deepEqual(
    countersOf(amount),
    counters({
      rows: 4,
      container_empty: 1,
      negative_zero: 1,
      zero: 1,
      not_exact_at_scale: 1,
      scale_unchecked: 1,
      currency_missing: 1,
    }),
  );
  assert.deepEqual(amount.types, { double: 2, int: 1 });
  assert.deepEqual(amount.residue, residue({ le_1e_7: 1 }));
  assert.deepEqual(
    amount.value_scale,
    valueScale({ scale_0: 2, scale_gt_6: 1 }),
  );
  assert.deepEqual(amount.currencies, {
    THB: { rows: 1, not_exact_at_scale: 1 },
    USD: { rows: 1, not_exact_at_scale: 0 },
  });
});

test("the fixture's '1.50' atomic amount is a non-canonical numeric string", () => {
  const atomic = field(
    fixture,
    `${FIXTURE_DB}.withdraws`,
    "/authorization_amount_atomic",
  );
  assert.equal(atomic.asset_scale, "onchain-base-units");
  assert.equal(atomic.declared_scale, 0);
  assert.deepEqual(
    countersOf(atomic),
    counters({
      rows: 4,
      missing: 2,
      numeric_string: 2,
      non_canonical_numeric_string: 1,
      not_exact_at_scale: 1,
    }),
  );
  assert.deepEqual(atomic.types, { string: 2 });
  // Residue buckets describe doubles only (I3's anomaly register).
  assert.deepEqual(atomic.residue, residue({}));
  assert.deepEqual(atomic.value_scale, valueScale({ scale_0: 1, scale_1: 1 }));
});

test("a nested fixed-scale field counts a missing parent as a missing value", () => {
  const bonus = field(
    fixture,
    `${FIXTURE_DB}.usermycashbacks`,
    "/metadata/firstTimeBonusAmount",
  );
  assert.equal(bonus.asset_scale, "fixed");
  assert.equal(bonus.declared_scale, 2);
  assert.deepEqual(countersOf(bonus), counters({ rows: 3, missing: 2 }));
  assert.deepEqual(bonus.types, { double: 1 });
  assert.deepEqual(bonus.value_scale, valueScale({ scale_0: 1 }));
});

test("every inventory field of a fixture collection is reported, in path order", () => {
  const withdraws = fixture.sections.money.namespaces.find(
    (n) => n.ns === `${FIXTURE_DB}.withdraws`,
  );
  const expected = MONEY_FIELDS.filter((f) => f.collection === "withdraws")
    .map((f) => pointerOf(f.segments))
    .sort();
  assert.deepEqual(
    withdraws.fields.map((f) => pointerOf(f.path)),
    expected,
  );
  const total = withdraws.fields.find(
    (f) => pointerOf(f.path) === "/amount_total",
  );
  assert.deepEqual(countersOf(total), counters({ rows: 4, missing: 4 }));
  // Collections outside the inventory get no money section.
  assert.equal(
    fixture.sections.money.namespaces.some(
      (n) => n.ns === `${FIXTURE_DB}.census_edges`,
    ),
    false,
  );
});

test("the money scan adds no blockers and leaks no fixture value", () => {
  assert.deepEqual(
    Object.entries(fixture.blockers)
      .filter(([, n]) => n > 0)
      .map(([name]) => name),
    ["malformed_documents", "unexpected_nonempty_databases"],
  );
  assertNoLeak(fixture, [...CANARIES, ...MONEY_CANARIES]);
});

// ── The rule matrix on one by-field amount (withdraws.amount_total) ──────

const W = "gogocash.withdraws";
const total = (...elements) => doc(id(), ...elements);
const thb = str("currency", "THB");

const matrix = run(W, [
  total(double("amount_total", 0.1 + 0.2), thb),
  total(double("amount_total", 1.000000005), thb),
  total(double("amount_total", 12.345), thb),
  total(double("amount_total", 12.34), thb),
  total(double("amount_total", 0.000001), str("currency", "USD")),
  total(doubleBits("amount_total", 0x7ff8000000000001n), thb),
  total(double("amount_total", Number.POSITIVE_INFINITY), thb),
  total(double("amount_total", Number.NEGATIVE_INFINITY), thb),
  total(double("amount_total", -0), thb),
  total(double("amount_total", -5.5), thb),
  total(str("amount_total", "12.30"), thb),
  total(str("amount_total", "canary-amount-text"), thb),
  total(str("amount_total", "+5"), thb),
  total(str("amount_total", "007"), thb),
  total(str("amount_total", ".5"), thb),
  total(str("amount_total", "-0"), thb),
  total(int64("amount_total", 2n ** 62n), thb),
  total(decimal128("amount_total", DECIMAL_1_50), thb),
  total(decimal128("amount_total", DECIMAL_NAN), thb),
  total(double("amount_total", 987654.321), str("currency", " thb ")),
  total(int32("amount_total", 5), str("currency", "XYZ-canary")),
  total(int32("amount_total", 5), int32("currency", 7)),
  total(int32("amount_total", 5), nul("currency")),
  total(int32("amount_total", 5)),
  total(bool("amount_total", 1), thb),
  total(nul("amount_total"), thb),
  total(thb),
  // A duplicated field: the first occurrence is the one classified.
  total(double("amount_total", 12.345), int32("amount_total", 1), thb),
]);

test("the rule matrix: each counter is counted once per row, as the audit defines it", () => {
  const f = field(matrix, W, "/amount_total");
  assert.deepEqual(
    countersOf(f),
    counters({
      rows: 28,
      missing: 1,
      null: 1,
      other: 1,
      numeric_string: 5,
      non_canonical_numeric_string: 5,
      nan: 2,
      infinity: 2,
      negative_zero: 1,
      negative: 1,
      zero: 2,
      not_exact_at_scale: 5,
      scale_unchecked: 5,
      beyond_safe_integer: 1,
      currency_missing: 2,
      currency_unrecognized: 2,
    }),
  );
  assert.deepEqual(f.types, {
    bool: 1,
    decimal: 2,
    double: 12,
    int: 4,
    long: 1,
    null: 1,
    string: 6,
  });
});

test("the rule matrix: residues are bucketed <= 1e-7, <= 1e-6 and > 1e-6 minor units", () => {
  const f = field(matrix, W, "/amount_total");
  assert.deepEqual(f.residue, residue({ le_1e_7: 1, le_1e_6: 1, gt_1e_6: 3 }));
});

test("the rule matrix: the value scale is the shortest decimal's, whatever the currency", () => {
  const f = field(matrix, W, "/amount_total");
  assert.deepEqual(
    f.value_scale,
    valueScale({
      scale_0: 9,
      scale_1: 3,
      scale_2: 1,
      scale_3_6: 4,
      scale_gt_6: 2,
    }),
  );
});

test("the rule matrix: currencies match trimmed and case-insensitive, per declared code", () => {
  const f = field(matrix, W, "/amount_total");
  assert.deepEqual(f.currency_path, ["currency"]);
  assert.deepEqual(f.currencies, {
    THB: { rows: 14, not_exact_at_scale: 5 },
    USD: { rows: 1, not_exact_at_scale: 0 },
    USDT: { rows: 0, not_exact_at_scale: 0 },
    USDC: { rows: 0, not_exact_at_scale: 0 },
    cUSD: { rows: 0, not_exact_at_scale: 0 },
  });
});

test("the rule matrix leaks no amount, currency or string", () => {
  assertNoLeak(matrix, MONEY_CANARIES);
});

// ── On-chain base units ──────────────────────────────────────────────────

test("on-chain amounts: integer digits beyond NUMERIC(78) and fractions are flagged", () => {
  const result = run(W, [
    total(str("authorization_amount_atomic", `1${"0".repeat(80)}`)),
    total(double("authorization_amount_atomic", 1e80)),
    total(str("authorization_amount_atomic", "1.50")),
    total(str("authorization_amount_atomic", "42")),
    total(int64("authorization_amount_atomic", -3n)),
  ]);
  const f = field(result, W, "/authorization_amount_atomic");
  assert.deepEqual(
    countersOf(f),
    counters({
      rows: 5,
      numeric_string: 3,
      non_canonical_numeric_string: 1,
      negative: 1,
      not_exact_at_scale: 1,
      beyond_safe_integer: 1,
      exceeds_numeric_78: 2,
    }),
  );
  assert.deepEqual(f.types, { double: 1, long: 1, string: 3 });
  assert.deepEqual(f.value_scale, valueScale({ scale_0: 4, scale_1: 1 }));
  assertNoLeak(result, ["1.50", "1e+80", "0".repeat(20)]);
});

// ── Array and nested containers ──────────────────────────────────────────

test("array paths: one row per element, and one per missing, null, empty or scalar container", () => {
  const U = "gogocash.usermycashbacks";
  const result = run(U, [
    doc(id(), str("balance", "canary-not-an-array")),
    doc(id(), nul("balance")),
    doc(id()),
    doc(
      id(),
      arr("balance", (i) => int32(i, 3)),
    ),
    doc(
      id(),
      arr(
        "balance",
        (i) => sub(i, double("amount", 1.25), str("currency", "usd")),
        (i) => sub(i, str("currency", "THB")),
      ),
    ),
    doc(id(), str("metadata", "canary-not-an-array")),
    doc(
      id(),
      arr("metadata", (i) => sub(i, int32("firstTimeBonusAmount", 1))),
    ),
  ]);
  const amount = field(result, U, "/balance/*/amount");
  assert.deepEqual(
    countersOf(amount),
    counters({
      rows: 8,
      container_not_array: 1,
      container_empty: 4,
      missing: 2,
    }),
  );
  assert.deepEqual(amount.types, { double: 1 });
  assert.deepEqual(amount.currencies, {
    THB: { rows: 0, not_exact_at_scale: 0 },
    USD: { rows: 1, not_exact_at_scale: 0 },
  });
  // A dotted path through a non-object is missing; through an array it is
  // an array value, as an aggregation `$metadata.firstTimeBonusAmount` reads it.
  const bonus = field(result, U, "/metadata/firstTimeBonusAmount");
  assert.deepEqual(
    countersOf(bonus),
    counters({ rows: 7, missing: 6, other: 1 }),
  );
  assert.deepEqual(bonus.types, { array: 1 });
  assertNoLeak(result, MONEY_CANARIES);
});

// ── The inventory ────────────────────────────────────────────────────────

test("MONEY_FIELDS is the committed inventory, with census paths", async () => {
  const { MONEY_FIELD_INVENTORY } =
    await import("../../../apps/api/scripts/money-field-inventory.ts");
  assert.equal(MONEY_FIELDS.length, MONEY_FIELD_INVENTORY.length);
  MONEY_FIELD_INVENTORY.forEach((entry, i) => {
    const mapped = MONEY_FIELDS[i];
    const toSegments = (dotted) =>
      dotted.split(".").map((s) => (s === "$[]" ? "*" : s));
    assert.equal(mapped.collection, entry.collection);
    assert.deepEqual(mapped.segments, toSegments(entry.field));
    assert.deepEqual(mapped.assetScale, entry.assetScale);
    if (entry.assetScale.kind === "by-field") {
      const currency = toSegments(entry.assetScale.currencyField);
      assert.deepEqual(mapped.currencySegments, currency);
      // The currency sits in the same object as the amount it scales.
      assert.deepEqual(currency.slice(0, -1), mapped.segments.slice(0, -1));
    } else {
      assert.equal(mapped.currencySegments, null);
    }
  });
});

test("the scan's vocabulary is static: the currency codes come from the inventory", () => {
  for (const code of ["THB", "USD", "USDT", "USDC", "cUSD", "VND"]) {
    assert.ok(
      moneyRulesScan.vocabulary.includes(code),
      `vocabulary lacks ${code}`,
    );
  }
  for (const canary of MONEY_CANARIES) {
    assert.equal(moneyRulesScan.vocabulary.includes(canary), false);
  }
});
