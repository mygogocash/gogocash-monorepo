import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  classify,
  buildPlan,
  flattenPages,
  validatePlan,
  applyPlan,
  rollback,
  taxonomy,
} from "./issue-classification.mjs";

const issue = (labels = [], changes = {}) => ({
  number: 1,
  title: "Example",
  body: "Example",
  state: "OPEN",
  labels: labels.map((name) => ({ name })),
  ...changes,
});
const review = {
  source: "source: planned-work",
  sourceEvidence: "Issue body: explicit founder request",
};
const reviewBoth = {
  ...review,
  area: "area: backend",
  areaEvidence: "Issue acceptance: API job",
};

test("source is never inferred from customer, topic, priority, type or monitoring labels", () => {
  const t = classify(
    issue([
      "customer",
      "bug",
      "cashback",
      "monitoring",
      "p0",
      "solve: both",
      "api",
    ]),
  );
  assert.deepEqual(t.add, ["source: needs-triage", "area: backend"]);
  for (const l of t.labels) assert.ok(t.after.includes(l));
});

test("one mapped area is deterministic; multiple mapped areas require primary-area review", () => {
  assert.ok(
    classify(issue(["ci-cd", "railway"])).after.includes("area: infra"),
  );
  assert.ok(
    classify(issue(["mobile", "api"])).after.includes("area: needs-triage"),
  );
  assert.ok(
    classify(issue(["database", "ux", "ledger"])).after.includes(
      "area: needs-triage",
    ),
  );
});

test("review supports planned work, customer reports, and unresolved diagnosis", () => {
  const t = classify(issue(["mobile", "cashback"]), {
    source: "source: customer-report",
    sourceEvidence: "#3406 What: member report",
    area: "area: needs-triage",
    areaEvidence: "#3406: competing unverified causes",
  });
  assert.deepEqual(t.add, ["source: customer-report", "area: needs-triage"]);
  assert.ok(t.after.includes("mobile"));
  assert.throws(
    () => classify(issue(), { source: "source: internal-finding" }),
    /missing evidence/,
  );
});

test("only fallback classification labels may be replaced; explicit classifications conflict safely", () => {
  const t = classify(
    issue([
      "source: needs-triage",
      "area: needs-triage",
      "api",
      "solve: human",
    ]),
    reviewBoth,
  );
  assert.deepEqual(t.remove, ["area: needs-triage", "source: needs-triage"]);
  assert.ok(t.after.includes("solve: human"));
  assert.match(
    classify(issue(["source: customer-report"]), review).blocked,
    /conflicts/,
  );
  assert.match(
    classify(issue(["area: app", "area: backend"])).blocked,
    /conflict/,
  );
  assert.match(classify(issue(["source: invented"])).blocked, /outside/);
});

test("reruns without a review preserve a deliberate unresolved diagnosis despite a legacy hint", () => {
  const t = classify(
    issue(["mobile", "source: customer-report", "area: needs-triage"]),
  );
  assert.deepEqual(t.add, []);
  assert.deepEqual(t.remove, []);
  assert.ok(t.after.includes("area: needs-triage"));
});

test("plans explicitly count open/closed history, exclude PRs and reject incomplete pagination", () => {
  const all = [issue(), issue([], { number: 2, state: "CLOSED" })];
  const plan = buildPlan(all);
  assert.deepEqual(plan.inventory, { total: 2, open: 1, closed: 1 });
  assert.equal(plan.tickets.length, 1);
  assert.equal(buildPlan(all, {}, "closed").tickets[0].number, 2);
  assert.throws(
    () => buildPlan([issue([], { pull_request: {} })]),
    /pull request/,
  );
  assert.throws(() => buildPlan([issue(), issue()]), /duplicate/);
  const page = {
    data: {
      repository: {
        issues: { totalCount: 2, nodes: [], pageInfo: { hasNextPage: false } },
      },
    },
  };
  assert.throws(() => flattenPages([page]), /incomplete/);
  assert.throws(
    () => flattenPages([{ errors: [{ message: "denied" }] }]),
    /failed/,
  );
  const first = issue([], {
    labels: { nodes: [], pageInfo: { hasNextPage: false } },
  });
  const second = { ...first, number: 2 };
  const paged = [first, second].map((i, index) => ({
    data: {
      repository: {
        issues: {
          totalCount: 2,
          nodes: [i],
          pageInfo: { hasNextPage: index === 0, endCursor: `cursor-${index}` },
        },
      },
    },
  }));
  assert.equal(flattenPages(paged).length, 2);
  assert.throws(() => flattenPages([paged[0]]), /incomplete/);
  const truncated = structuredClone(paged);
  truncated[1].data.repository.issues.nodes[0].labels.pageInfo.hasNextPage = true;
  assert.throws(() => flattenPages(truncated), /incomplete/);
});

function fakeApi(initial) {
  const current = structuredClone(initial);
  const calls = [];
  return {
    current,
    calls,
    api(args, body) {
      calls.push({ args, body });
      if (args.includes("--slurp")) return [taxonomy.labels];
      const path = args.at(-1);
      if (!args.includes("--method")) return structuredClone(current);
      assert.ok(!args.includes("PATCH") && !args.includes("PUT"));
      if (args.includes("POST"))
        current.labels = [
          ...current.labels,
          ...body.labels.map((name) => ({ name })),
        ];
      if (args.includes("DELETE"))
        current.labels = current.labels.filter(
          (l) => l.name !== decodeURIComponent(path.split("/").at(-1)),
        );
      return structuredClone(current);
    },
  };
}

test("live apply journals before mutation, preserves labels and is idempotent on fresh inventory", () => {
  const initial = issue(["bug", "p1", "solve: both", "api"]);
  const plan = buildPlan([initial], { 1: review });
  const fake = fakeApi(initial);
  const dir = mkdtempSync(join(tmpdir(), "issue-classification-"));
  try {
    const path = join(dir, "journal.jsonl");
    assert.deepEqual(applyPlan(plan, path, fake.api), {
      applied: 1,
      skipped: 0,
    });
    const entries = readFileSync(path, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.equal(entries[0].kind, "intent");
    assert.equal(entries[1].kind, "verified");
    assert.deepEqual(entries[1].after, plan.tickets[0].after);
    assert.equal(buildPlan([fake.current], { 1: review }).summary.changes, 0);
    fake.current.labels.push({ name: "later-unrelated-label" });
    assert.equal(rollback(entries, false, fake.api)[0].remove.length, 2);
    rollback(entries, true, fake.api);
    assert.ok(
      fake.current.labels.some((l) => l.name === "later-unrelated-label"),
    );
    assert.equal(
      fake.current.labels.filter(
        (l) => l.name.startsWith("source:") || l.name.startsWith("area:"),
      ).length,
      0,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("apply skips stale content, labels, state and PRs; crafted plans cannot remove legacy labels", () => {
  const initial = issue(["api"]);
  const plan = buildPlan([initial]);
  for (const patch of [
    { body: "changed" },
    { state: "CLOSED" },
    { labels: [{ name: "mobile" }] },
    { pull_request: {} },
  ]) {
    const fake = fakeApi({ ...initial, ...patch });
    const dir = mkdtempSync(join(tmpdir(), "issue-classification-"));
    try {
      assert.equal(applyPlan(plan, join(dir, "j"), fake.api).applied, 0);
      assert.equal(
        fake.calls.filter((c) => c.args.includes("--method")).length,
        0,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const malicious = structuredClone(plan);
  malicious.tickets[0].remove = ["api"];
  assert.throws(() => validatePlan(malicious), /fallback removals/);
});

test("rollback restores removed fallbacks, recovers interrupted writes and skips later classification changes", () => {
  const initial = issue(["api", "source: needs-triage", "area: needs-triage"]);
  const t = classify(initial, reviewBoth);
  const entry = {
    kind: "intent",
    number: 1,
    before: t.labels,
    after: t.after,
    add: t.add,
    remove: t.remove,
  };
  const partial = fakeApi(issue([...t.labels, ...t.add]));
  rollback([entry], true, partial.api);
  assert.deepEqual(partial.current.labels.map((l) => l.name).sort(), t.labels);
  const later = fakeApi(
    issue(["api", "source: customer-report", "area: backend"]),
  );
  assert.match(rollback([entry], true, later.api)[0].skipped, /changed/);
  assert.equal(
    later.calls.filter((c) => c.args.includes("--method")).length,
    0,
  );
  const changedAfterVerified = fakeApi(
    issue(["api", "source: needs-triage", "area: backend"]),
  );
  const verified = { kind: "verified", number: 1, after: t.after };
  assert.match(
    rollback([entry, verified], true, changedAfterVerified.api)[0].skipped,
    /changed/,
  );
  assert.equal(
    changedAfterVerified.calls.filter((c) => c.args.includes("--method"))
      .length,
    0,
  );
});
