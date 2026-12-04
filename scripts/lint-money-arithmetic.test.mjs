import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  extractReduceCalls,
  findingsInSource,
  isProtectedPath,
} from "./lint-money-arithmetic.mjs";

test("isProtectedPath covers founder-locked money lanes", () => {
  assert.equal(isProtectedPath("apps/api/src/withdraw/withdraw.service.ts"), true);
  assert.equal(isProtectedPath("apps/api/src/admin/referrals/referral-receipt.ts"), true);
  assert.equal(isProtectedPath("apps/api/src/rewards/quest.ts"), true);
  assert.equal(isProtectedPath("apps/api/src/affiliate/auto-pick.ts"), true);
  assert.equal(isProtectedPath("apps/api/src/spend/spend.service.ts"), false);
  assert.equal(isProtectedPath("apps/admin/src/lib/myCashbackList.ts"), false);
});

test("extractReduceCalls balances nested parentheses", () => {
  const src = "const n = xs.reduce((s, x) => s + (Number(x.amount) || 0), 0);";
  const calls = extractReduceCalls(src);
  assert.equal(calls.length, 1);
  assert.match(calls[0].body, /amount/);
});

test("flags sum + row.amount reduce", () => {
  const src = `
    export const total = rows.reduce((sum, row) => sum + row.amount, 0);
  `;
  const findings = findingsInSource(src, "fixture.ts");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].rule, "no-raw-money-reduce");
});

test("flags amount_minor, payout, and parenthesized Number(amount) reduces", () => {
  const a = findingsInSource(
    "rows.reduce((sum, row) => sum + row.amount_minor, 0);",
    "a.ts",
  );
  const b = findingsInSource(
    "held.reduce((sum, row) => sum + Number(row.payout), 0);",
    "b.ts",
  );
  const c = findingsInSource(
    "rows.reduce((sum, row) => sum + (Number(row?.amount) || 0), 0);",
    "c.ts",
  );
  const d = findingsInSource(
    "listed.reduce((sum, seed) => sum + (seed.owed_satang ?? 0), 0);",
    "d.ts",
  );
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  assert.equal(c.length, 1);
  assert.equal(d.length, 1);
});

test("does not flag a non-money reduce", () => {
  const findings = findingsInSource(
    "names.reduce((sum, row) => sum + row.weight, 0);",
    "w.ts",
  );
  assert.equal(findings.length, 0);
});

test("flags currency-map amount rewrite reduces", () => {
  const src = `
    const grouped = list.reduce((acc, cashback) => {
      cashback.balance?.forEach((balance) => {
        const currency = balance.currency || "THB";
        acc[currency] = {
          ...balance,
          amount: (acc[currency]?.amount || 0) + (balance.amount || 0),
        };
      });
      return acc;
    }, {});
  `;
  const findings = findingsInSource(src, "map.ts");
  assert.equal(findings.length, 1);
});

// Admin's fixture moved here from its ESLint selector (#7420): with no
// baseline, the CLI must fail on the raw reduce it holds.
test("the CLI fails on admin's raw-reduce fixture when no baseline applies", () => {
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL("./lint-money-arithmetic.mjs", import.meta.url)),
      "--no-baseline",
      "apps/admin/lint-fixtures/money-arithmetic/raw-reduce.tsx",
    ],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    /raw-reduce\.tsx:\d+\s+no-raw-money-reduce/,
  );
  assert.match(result.stderr, /1 new finding\(s\)/);
});
