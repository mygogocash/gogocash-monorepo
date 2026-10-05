// I3 census.json cross-check (#3029, plan errata 11).
//
// Synthetic census JSON and a synthetic anomaly register. No archive and no
// network. A tampered residue count must fail.
import assert from "node:assert/strict";
import test from "node:test";

import { crossCheckMoneyAnomalies } from "../lib/i3-census-cross-check.mjs";

const RESIDUE = { le_1e_7: 0, le_1e_6: 0, gt_1e_6: 0 };

function census(fields) {
  return {
    schema: "migration-census/v1",
    sections: {
      money: {
        namespaces: [{ ns: "app.withdraws", fields }],
      },
    },
  };
}

function field(extra) {
  return {
    path: ["amount"],
    asset_scale: "fixed",
    residue: { ...RESIDUE },
    nan: 0,
    infinity: 0,
    not_exact_at_scale: 0,
    scale_unchecked: 0,
    ...extra,
  };
}

function row(residueClass, count, path = ["amount"]) {
  return { collection: "withdraws", path, residue_class: residueClass, count };
}

test("an exact match passes and ignores not_exact_at_scale", () => {
  const report = crossCheckMoneyAnomalies(
    census([
      field({
        residue: { le_1e_7: 2, le_1e_6: 1, gt_1e_6: 0 },
        nan: 1,
        infinity: 1,
        not_exact_at_scale: 99,
      }),
    ]),
    {
      rows: [
        row("le_1e_7", 2),
        row("le_1e_6", 1),
        row("gt_1e_6", 0),
        row(null, 2),
      ],
    },
  );
  assert.equal(report.result, "PASS");
  assert.deepEqual(report.failures, []);
  assert.equal(report.reconciliation.paths, 1);
  assert.equal(report.reconciliation.census_rows, 5);
  assert.equal(report.reconciliation.register_rows, 5);
  assert.equal(report.reconciliation.currency_unjudged, 0);
  assert.equal(report.reconciliation.untyped, 0);
});

test("a tampered residue count fails the exact class", () => {
  const report = crossCheckMoneyAnomalies(
    census([field({ residue: { ...RESIDUE, le_1e_7: 2 } })]),
    { rows: [row("le_1e_7", 3)] },
  );
  assert.equal(report.result, "FAIL");
  assert.deepEqual(report.failures, [
    { collection: "withdraws", path: ["amount"], kind: "le_1e_7" },
  ]);
});

test("a by-field path is bounded by scale_unchecked, reported as currency_unjudged", () => {
  const body = field({
    asset_scale: "by-field",
    scale_unchecked: 2,
    residue: { ...RESIDUE, le_1e_7: 5 },
  });
  const within = crossCheckMoneyAnomalies(census([body]), {
    rows: [row("le_1e_7", 7)],
  });
  assert.equal(within.result, "PASS");
  assert.equal(within.reconciliation.currency_unjudged, 2);

  const beyond = crossCheckMoneyAnomalies(census([body]), {
    rows: [row("le_1e_7", 8)],
  });
  assert.equal(beyond.result, "FAIL");
  assert.deepEqual(beyond.failures, [
    { collection: "withdraws", path: ["amount"], kind: "le_1e_7:unjudged-bound" },
    { collection: "withdraws", path: ["amount"], kind: "total:unjudged-bound" },
  ]);
});

test("an explicit currency_unjudged bound covers rows the census judged at another scale", () => {
  const body = field({
    asset_scale: "fixed",
    currency_unjudged: 1,
    residue: { ...RESIDUE, gt_1e_6: 4 },
  });
  const within = crossCheckMoneyAnomalies(census([body]), {
    rows: [row("gt_1e_6", 5)],
  });
  assert.equal(within.result, "PASS");
  assert.equal(within.reconciliation.currency_unjudged, 1);

  const split = crossCheckMoneyAnomalies(census([body]), {
    rows: [row("le_1e_7", 1), row("gt_1e_6", 5)],
  });
  assert.equal(split.result, "FAIL");
  assert.ok(
    split.failures.some((failure) => failure.kind === "total:unjudged-bound"),
  );
});

test("non-finite rows stay exact on a bounded path", () => {
  const body = field({
    asset_scale: "by-field",
    scale_unchecked: 4,
    nan: 1,
    infinity: 1,
  });
  const report = crossCheckMoneyAnomalies(census([body]), {
    rows: [row(null, 1)],
  });
  assert.equal(report.result, "FAIL");
  assert.deepEqual(report.failures, [
    { collection: "withdraws", path: ["amount"], kind: "non-finite" },
  ]);
});

test("an untyped path is reported and not compared, and a register row on it fails", () => {
  const body = field({
    untyped: true,
    residue: { ...RESIDUE, le_1e_6: 4 },
    nan: 1,
  });
  const quiet = crossCheckMoneyAnomalies(census([body]), { rows: [] });
  assert.equal(quiet.result, "PASS");
  assert.equal(quiet.reconciliation.untyped, 5);
  assert.equal(quiet.reconciliation.paths, 0);

  const occupied = crossCheckMoneyAnomalies(census([body]), {
    rows: [row("le_1e_6", 4)],
  });
  assert.equal(occupied.result, "FAIL");
  assert.deepEqual(occupied.failures, [
    { collection: "withdraws", path: ["amount"], kind: "register-only" },
  ]);
  assert.equal(occupied.reconciliation.untyped, 5);
});

test("an unknown residue class and a register-only path fail without echoing the class", () => {
  const secret = "person@example.invalid";
  const report = crossCheckMoneyAnomalies(census([field()]), {
    rows: [
      row(secret, 1),
      { collection: "withdraws", path: ["other"], residue_class: "le_1e_7", count: 1 },
    ],
  });
  assert.equal(report.result, "FAIL");
  const text = JSON.stringify(report);
  assert.equal(text.includes(secret), false);
  assert.deepEqual(
    report.failures.map((failure) => failure.kind).sort(),
    ["register-only", "unknown-class"],
  );
});
