import assert from "node:assert/strict";
import { test } from "node:test";

import {
  dayStamp,
  heuristicRiskForPaths,
  pickWeightedSample,
  renderSampleMarkdown,
  runSampleMerged,
} from "./sample-merged.mjs";

test("dayStamp is UTC YYYY-MM-DD", () => {
  assert.equal(dayStamp(new Date("2026-10-31T23:30:00Z")), "2026-10-31");
  assert.equal(dayStamp(new Date("2026-11-01T00:00:00Z")), "2026-11-01");
});

test("heuristicRiskForPaths ranks withdraw high and docs low", () => {
  assert.equal(
    heuristicRiskForPaths(["apps/api/src/withdraw/withdraw.service.ts"]).tier,
    "high",
  );
  assert.equal(
    heuristicRiskForPaths(["packages/contracts/src/money.ts"]).tier,
    "medium",
  );
  assert.equal(heuristicRiskForPaths(["knowledge/quality/README.md"]).tier, "low");
});

test("pickWeightedSample is deterministic for a fixed seed", () => {
  const items = [
    { id: "a", tier: "low" },
    { id: "b", tier: "high" },
    { id: "c", tier: "medium" },
    { id: "d", tier: "low" },
    { id: "e", tier: "high" },
    { id: "f", tier: "medium" },
    { id: "g", tier: "low" },
  ];
  const first = pickWeightedSample(items, 5, 20261031).map((x) => x.id);
  const second = pickWeightedSample(items, 5, 20261031).map((x) => x.id);
  assert.deepEqual(first, second);
  assert.equal(first.length, 5);
});

test("pickWeightedSample prefers high tier over many lows (property-ish)", () => {
  const items = [
    { id: "h1", tier: "high" },
    { id: "h2", tier: "high" },
    ...Array.from({ length: 20 }, (_, i) => ({ id: `l${i}`, tier: "low" })),
  ];
  let highHits = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const picked = pickWeightedSample(items, 3, seed);
    highHits += picked.filter((p) => p.tier === "high").length;
  }
  // Across 40 seeds × 3 picks, high (weight 5) should outpace a uniform draw.
  // Uniform expectation ≈ 40 * 3 * (2/22) ≈ 10.9; require a clear lift.
  assert.ok(highHits > 20, `expected many high picks, got ${highHits}`);
});

test("runSampleMerged selects inside the 24h window and writes a stub", async () => {
  const now = new Date("2026-10-31T15:00:00Z");
  const writes = [];
  const result = await runSampleMerged({
    now,
    dryRun: false,
    sampleSize: 5,
    riskForPaths: heuristicRiskForPaths,
    listMerged: () => [
      {
        number: 1,
        title: "docs: readme",
        url: "https://example.test/1",
        mergedAt: "2026-10-31T10:00:00Z",
        files: ["README.md"],
      },
      {
        number: 2,
        title: "fix(api): withdraw gate",
        url: "https://example.test/2",
        mergedAt: "2026-10-31T11:00:00Z",
        files: ["apps/api/src/withdraw/withdraw.service.ts"],
      },
      {
        number: 3,
        title: "feat(contracts): money",
        url: "https://example.test/3",
        mergedAt: "2026-10-31T12:00:00Z",
        files: ["packages/contracts/src/money.ts"],
      },
      {
        number: 4,
        title: "old merge",
        url: "https://example.test/4",
        mergedAt: "2026-10-29T12:00:00Z",
        files: ["apps/api/src/withdraw/x.ts"],
      },
      {
        number: 5,
        title: "chore: lint",
        url: "https://example.test/5",
        mergedAt: "2026-10-31T13:00:00Z",
        files: ["apps/admin/src/lib/x.ts"],
      },
      {
        number: 6,
        title: "fix(api): referral",
        url: "https://example.test/6",
        mergedAt: "2026-10-31T14:00:00Z",
        files: ["apps/api/src/admin/referrals/x.ts"],
      },
    ],
    writeFile: (p, body) => {
      writes.push({ p, body });
    },
    mkdir: () => {},
  });

  assert.equal(result.day, "2026-10-31");
  assert.equal(result.candidateCount, 5); // #4 is outside the window
  assert.ok(result.selected.length <= 5);
  assert.equal(writes.length, 1);
  assert.match(writes[0].p, /knowledge\/quality\/samples\/2026-10-31\.md$/);
  assert.match(writes[0].body, /Merged-PR sample/);
  assert.match(writes[0].body, /fresh-context review/);
  // High-tier withdraw/referral should be favoured in the selection.
  const numbers = new Set(result.selected.map((p) => p.number));
  assert.ok(numbers.has(2) || numbers.has(6));
});

test("renderSampleMarkdown never tells the reviewer to comment on GitHub", () => {
  const md = renderSampleMarkdown({
    day: "2026-10-31",
    windowStart: new Date("2026-10-30T15:00:00Z"),
    windowEnd: new Date("2026-10-31T15:00:00Z"),
    selected: [
      {
        number: 9,
        title: "example",
        tier: "low",
        reasons: [],
        mergedAt: "2026-10-31T12:00:00Z",
        url: "https://example.test/9",
        files: ["a.ts"],
      },
    ],
  });
  assert.match(md, /Do not comment on the merged PRs/);
  assert.doesNotMatch(md, /gh pr comment/i);
});
