import assert from "node:assert/strict";
import { test } from "node:test";

import { formatAppliedAt, formatCounts, ledgerDraftProblems, renderLedgerDraft, type LedgerDraftInput } from "../src/ledger-draft.ts";
import { ledgerValueViolations } from "../src/ledger-rules.ts";
import type { Counts } from "../src/types.ts";

// The #3043 validator is the contract: a draft that it rejects is useless to
// the founder. Imported from the repo root by relative path, as the brief asks.
const ledgerCheck = (await import(
  new URL("../../../scripts/check-migration-ledger.mjs", import.meta.url).href
)) as { validateEntry(text: string): string[] };

const BASE: LedgerDraftInput = {
  stepId: "images-on",
  stepVersion: 1,
  environment: "preview",
  planDigest: "0123456789abcdef",
  operator: "kunanon",
  preCounts: { collections_to_enable: 3 },
  postCounts: { collections_to_enable: 0 },
  runId: "drill-run-41",
  appliedAt: "2026-10-02T12:00:01Z",
  imageSha: "local",
  preApplyDump: null,
  preApplyDumpDeleteBy: null,
  result: "PASS",
};

function frontMatter(text: string): Map<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, "the draft must open with a front-matter block");
  return new Map(
    match[1]!.split("\n").map((line) => {
      const at = line.indexOf(":");
      return [line.slice(0, at), line.slice(at + 1).trim()] as [string, string];
    }),
  );
}

test("a draft for every step passes the #3043 ledger validator", () => {
  for (const stepId of ["images-on", "images-off", "oplog-retention", "purge-identity-documents", "backfill-gototrack-detection-retention"]) {
    const dumps = stepId === "purge-identity-documents" || stepId === "backfill-gototrack-detection-retention";
    const draft = renderLedgerDraft({
      ...BASE,
      stepId,
      preApplyDump: dumps ? "mongodump/preview/2026-10-02T03-00Z.archive.gz" : null,
      preApplyDumpDeleteBy: dumps ? "2026-11-01" : null,
    });
    assert.deepEqual(ledgerCheck.validateEntry(draft), [], stepId);
  }
});

test("ops-run fills the run fields and leaves the founder fields as placeholders", () => {
  const fields = frontMatter(renderLedgerDraft({ ...BASE, environment: "production" }));
  assert.deepEqual([...fields.keys()], [
    "step_id",
    "environment",
    "plan_digest",
    "operator",
    "approver",
    "approval_quote",
    "approved_at",
    "pre_counts",
    "post_counts",
    "run_id",
    "applied_at",
    "result",
  ]);
  assert.equal(fields.get("step_id"), "images-on");
  assert.equal(fields.get("environment"), "production");
  assert.equal(fields.get("plan_digest"), "0123456789abcdef");
  assert.equal(fields.get("operator"), "kunanon");
  assert.equal(fields.get("pre_counts"), '{"collections_to_enable":3}');
  assert.equal(fields.get("post_counts"), '{"collections_to_enable":0}');
  assert.equal(fields.get("run_id"), "drill-run-41");
  assert.equal(fields.get("applied_at"), "2026-10-02T12:00:01Z");
  assert.equal(fields.get("result"), "PASS");
  for (const founderField of ["approver", "approval_quote", "approved_at"]) {
    assert.match(fields.get(founderField) ?? "", /<founder fills/, `${founderField} is the founder's to fill`);
  }
});

test("the body names the image and the pre-apply dump key, never a target", () => {
  const draft = renderLedgerDraft({ ...BASE, imageSha: "b".repeat(40), preApplyDump: "mongodump/preview/x.archive.gz" });
  const body = draft.replace(/^---\n[\s\S]*?\n---\n/, "");
  assert.match(body, new RegExp(`image ${"b".repeat(40)}`));
  assert.match(body, /mongodump\/preview\/x\.archive\.gz/);
  assert.match(body, /images-on v1/);
  assert.doesNotMatch(draft, /mongodb|railway\.internal|:27017/);
});

test("counts are sorted, value-free integers or the literal none", () => {
  assert.equal(formatCounts({ b: 2, a: 0 }), '{"a":0,"b":2}');
  assert.equal(formatCounts({}), "none");
  const malformed: Array<Record<string, unknown>> = [{ a: -1 }, { a: 1.5 }, { a: Number.NaN }, { Bad: 1 }, { "a b": 1 }, { a: "3" }];
  for (const bad of malformed) {
    assert.throws(() => formatCounts(bad as Counts), TypeError, JSON.stringify(bad));
  }
});

test("a draft refuses fields that would break the ledger's value rules", () => {
  assert.throws(() => renderLedgerDraft({ ...BASE, planDigest: "nothex" }), TypeError);
  assert.throws(() => renderLedgerDraft({ ...BASE, operator: "someone@example.com" }), TypeError);
  assert.throws(() => renderLedgerDraft({ ...BASE, runId: "mongodb://h/db" }), TypeError);
  assert.throws(() => renderLedgerDraft({ ...BASE, environment: "staging" as LedgerDraftInput["environment"] }), TypeError);
});

test("a draft the #3043 checker would reject is refused, naming the rule only", () => {
  const rejected: Array<[string, Partial<LedgerDraftInput>]> = [
    ["24-hex run id", { runId: "0123456789abcdef01234567" }],
    ["internal hostname in the run id", { runId: "drill.railway.internal" }],
    ["internal hostname in the dump key", { preApplyDump: "mongodump/mongo.railway.internal/x.archive.gz" }],
    ["24-hex id in the dump key", { preApplyDump: "mongodump/0123456789abcdef01234567.archive.gz" }],
    ["24-hex operator", { operator: "0123456789abcdef01234567" }],
  ];
  for (const [label, override] of rejected) {
    assert.throws(
      () => renderLedgerDraft({ ...BASE, ...override }),
      (error: unknown) =>
        error instanceof TypeError &&
        /check-migration-ledger/.test(error.message) &&
        !/railway|0123456789abcdef/.test(error.message),
      label,
    );
  }
});

test("the value probe reports only the checker's value rules, so clean values pass it", () => {
  assert.deepEqual(ledgerValueViolations(""), []);
  assert.deepEqual(ledgerValueViolations("mongodump/preview/2026-10-02T03-00Z.archive.gz"), []);
  assert.deepEqual(ledgerValueViolations("0123456789abcdef01234567"), ["24-hex id"]);
  assert.deepEqual(ledgerValueViolations("mongo.railway.internal"), ["internal hostname"]);
  assert.deepEqual(ledgerDraftProblems(BASE), []);
  assert.deepEqual(ledgerDraftProblems({ ...BASE, runId: "0123456789abcdef01234567" }), ["scripts/check-migration-ledger.mjs: 24-hex id"]);
  assert.deepEqual(ledgerDraftProblems({ ...BASE, planDigest: "nothex" }), ["plan_digest: wrong shape"]);
});

test("the body names the last day the dump may exist when ops-run took the dump", () => {
  const body = (input: Partial<LedgerDraftInput>) =>
    renderLedgerDraft({ ...BASE, preApplyDump: "mongodump/preview/x", ...input }).replace(/^---\n[\s\S]*?\n---\n/, "");
  // The last day the dump may exist, so "by the end of", never "after", which would allow one day more.
  assert.match(
    body({ preApplyDumpDeleteBy: "2026-11-01" }),
    /The pre-apply dump is evidence key mongodump\/preview\/x, to be deleted by the end of 2026-11-01 \(UTC\)\.\n$/,
  );
  // A step that only binds a key, without taking the dump, keeps the key-only sentence.
  assert.match(body({ preApplyDumpDeleteBy: null }), /The pre-apply dump is evidence key mongodump\/preview\/x\.\n$/);
});

test("applied_at and the deletion date must have their exact shapes", () => {
  for (const appliedAt of ["2026-10-02T12:00:01.000Z", "2026-10-02 12:00:01Z", "2026-10-02T12:00:01+07:00", "now", ""]) {
    assert.throws(() => renderLedgerDraft({ ...BASE, appliedAt }), TypeError, appliedAt);
    assert.deepEqual(ledgerDraftProblems({ ...BASE, appliedAt }), ["applied_at: wrong shape"], appliedAt);
  }
  for (const preApplyDumpDeleteBy of ["2026-11-1", "2026-11-01T00:00:00Z", "soon"]) {
    assert.throws(
      () => renderLedgerDraft({ ...BASE, preApplyDump: "mongodump/preview/x", preApplyDumpDeleteBy }),
      TypeError,
      preApplyDumpDeleteBy,
    );
  }
  // A deletion date without a dump key has nothing to date.
  assert.throws(() => renderLedgerDraft({ ...BASE, preApplyDump: null, preApplyDumpDeleteBy: "2026-11-01" }), TypeError);
});

test("formatAppliedAt rounds up to the whole second in UTC", () => {
  assert.equal(formatAppliedAt(new Date("2026-10-02T12:00:00.000Z")), "2026-10-02T12:00:00Z");
  assert.equal(formatAppliedAt(new Date("2026-10-02T12:00:00.001Z")), "2026-10-02T12:00:01Z");
  assert.equal(formatAppliedAt(new Date("2026-10-02T12:00:00.999Z")), "2026-10-02T12:00:01Z");
});
