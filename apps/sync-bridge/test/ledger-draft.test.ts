import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CLEAR_HALT_STEP_ID,
  clearHaltDraftProblems,
  formatAppliedAt,
  renderClearHaltDraft,
  renderReverseClearHaltDraft,
  REVERSE_CLEAR_HALT_STEP_ID,
  reverseClearHaltDraftProblems,
  type ClearHaltDraftInput,
  type ReverseClearHaltDraftInput,
} from "../src/ledger-draft.ts";

// The #3043 validator is the contract: a draft it rejects is useless to the
// founder.
const ledgerCheck = (await import(new URL("../../../scripts/check-migration-ledger.mjs", import.meta.url).href)) as {
  validateEntry(text: string): string[];
};

const BASE: ClearHaltDraftInput = {
  environment: "preview",
  operator: "kunanon",
  reason: "transform-failed",
  haltKind: "apply",
  probe: "applied",
  marginLow: false,
  appliedAt: "2026-10-03T12:00:01Z",
  planDigest: null,
};

/** The front matter's keys and values, in order. */
function frontMatter(text: string): Array<[string, string]> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(match, "the draft must open with a front-matter block");
  return match[1]!.split("\n").map((line) => {
    const at = line.indexOf(":");
    return [line.slice(0, at), line.slice(at + 1).trim()];
  });
}

test("every draft shape passes the #3043 ledger validator", () => {
  for (const environment of ["preview", "production"] as const) {
    for (const haltKind of ["pre-open", "server", "capture", "apply", "unexpected", null] as const) {
      for (const probe of ["applied", "no-group", "skipped"] as const) {
        for (const marginLow of [false, true]) {
          for (const planDigest of [null, "0123456789abcdef"]) {
            const draft = renderClearHaltDraft({ ...BASE, environment, haltKind, probe, marginLow, planDigest });
            assert.deepEqual(ledgerCheck.validateEntry(draft), [], `${environment} ${haltKind} ${probe} ${marginLow} ${planDigest}`);
          }
        }
      }
    }
  }
});

test("the front matter follows TEMPLATE.md, with applied_at after run_id and the founder fields as placeholders", () => {
  const fields = frontMatter(renderClearHaltDraft({ ...BASE, environment: "production" }));
  assert.deepEqual(
    fields.map(([key]) => key),
    [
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
    ],
  );
  const map = new Map(fields);
  assert.equal(CLEAR_HALT_STEP_ID, "d4-clear-halt");
  assert.equal(map.get("step_id"), "d4-clear-halt");
  assert.equal(map.get("environment"), "production");
  assert.equal(map.get("plan_digest"), "none");
  // A confirmed production clear records the digest the founder approved.
  const confirmed = new Map(frontMatter(renderClearHaltDraft({ ...BASE, environment: "production", planDigest: "0123456789abcdef" })));
  assert.equal(confirmed.get("plan_digest"), "0123456789abcdef");
  assert.equal(map.get("operator"), "kunanon");
  assert.equal(map.get("applied_at"), "2026-10-03T12:00:01Z");
  assert.equal(map.get("result"), "PASS");
  for (const key of ["approver", "approval_quote", "approved_at", "run_id"]) {
    assert.match(map.get(key)!, /<founder fills: [^>]+>/, key);
  }
});

test("the body names the cleared code, the halt kind and the probe outcome, and nothing else", () => {
  const draft = renderClearHaltDraft({ ...BASE, marginLow: true });
  const body = draft.slice(draft.indexOf("\n---\n") + 5);
  assert.match(body, /transform-failed/);
  assert.match(body, /halt kind apply/);
  assert.match(body, /applied one group and rolled it back/);
  assert.match(body, /under the 24 h margin/);
  assert.match(renderClearHaltDraft({ ...BASE, probe: "no-group", haltKind: "server" }), /closed no group/);
  assert.match(renderClearHaltDraft({ ...BASE, probe: "skipped", haltKind: "pre-open" }), /did not run/);
  assert.match(renderClearHaltDraft({ ...BASE, haltKind: null }), /halt kind not recorded/);
});

test("planned values the ledger would reject are reported by name and refused by the renderer", () => {
  const cases: Array<[Partial<ClearHaltDraftInput>, RegExp]> = [
    // A code can be 24 hex characters, which the ledger reads as a document id.
    [{ reason: "0123456789abcdef01234567" }, /24-hex id/],
    // An operator name can spell an internal hostname.
    [{ operator: "bridge.railway.internal" }, /internal hostname/],
    [{ operator: "Upper" }, /operator: wrong shape/],
    [{ reason: "has space" }, /reason: wrong shape/],
    [{ environment: "staging" as never }, /environment: wrong shape/],
    [{ haltKind: "network" as never }, /halt kind: wrong shape/],
    [{ probe: "maybe" as never }, /probe: wrong shape/],
    [{ appliedAt: "2026-10-03T12:00:01.5Z" }, /applied_at: wrong shape/],
    [{ appliedAt: "2026-02-30T12:00:01Z" }, /applied_at: wrong shape/],
    [{ planDigest: "0123456789ABCDEF" }, /plan_digest: wrong shape/],
    [{ planDigest: "none" }, /plan_digest: wrong shape/],
  ];
  for (const [change, rule] of cases) {
    const input = { ...BASE, ...change };
    const problems = clearHaltDraftProblems(input);
    assert.ok(problems.some((problem) => rule.test(problem)), `${JSON.stringify(Object.keys(change))}: ${problems.join("; ")}`);
    assert.throws(() => renderClearHaltDraft(input), TypeError);
    // Problems name fields and rules, never the value.
    for (const value of Object.values(change)) {
      if (typeof value === "string" && value.length > 6) {
        assert.ok(!problems.join(" ").includes(value), "a problem never quotes the value");
      }
    }
  }
  assert.deepEqual(clearHaltDraftProblems(BASE), []);
});

test("formatAppliedAt is UTC to the second, rounded up", () => {
  assert.equal(formatAppliedAt(new Date("2026-10-03T12:00:00.000Z")), "2026-10-03T12:00:00Z");
  assert.equal(formatAppliedAt(new Date("2026-10-03T12:00:00.001Z")), "2026-10-03T12:00:01Z");
  assert.equal(formatAppliedAt(new Date("2026-10-03T23:59:59.500Z")), "2026-10-04T00:00:00Z");
  assert.throws(() => formatAppliedAt(new Date(Number.NaN)), TypeError);
});

// ------------------------------------------- reverse-clear-halt (#3016 W2)

const REVERSE: ReverseClearHaltDraftInput = {
  environment: "preview",
  operator: "kunanon",
  reason: "mongo-write-failed.11000",
  ns: "gogocash.users",
  haltKind: "rejection",
  probe: "planned",
  appliedAt: "2026-10-05T12:00:01Z",
  planDigest: null,
};

test("every reverse draft shape passes the #3043 ledger validator", () => {
  for (const environment of ["preview", "production"] as const) {
    for (const haltKind of ["rejection", "refusal", "transient", "unexpected", null] as const) {
      for (const probe of ["planned", "planned-unchecked", "no-rows"] as const) {
        for (const ns of ["gogocash.users", "gogocash.offers.extra_point", null]) {
          for (const planDigest of [null, "0123456789abcdef"]) {
            const draft = renderReverseClearHaltDraft({ ...REVERSE, environment, haltKind, probe, ns, planDigest });
            assert.deepEqual(ledgerCheck.validateEntry(draft), [], `${environment} ${haltKind} ${probe} ${ns} ${planDigest}`);
          }
        }
      }
    }
  }
});

test("the reverse draft's front matter follows TEMPLATE.md with step reverse-clear-halt and the confirmed digest", () => {
  const fields = frontMatter(renderReverseClearHaltDraft({ ...REVERSE, environment: "production", planDigest: "0123456789abcdef" }));
  assert.deepEqual(
    fields.map(([key]) => key),
    ["step_id", "environment", "plan_digest", "operator", "approver", "approval_quote", "approved_at", "pre_counts", "post_counts", "run_id", "applied_at", "result"],
  );
  const map = new Map(fields);
  assert.equal(REVERSE_CLEAR_HALT_STEP_ID, "reverse-clear-halt");
  assert.equal(map.get("step_id"), "reverse-clear-halt");
  assert.equal(map.get("environment"), "production");
  assert.equal(map.get("plan_digest"), "0123456789abcdef");
  assert.equal(map.get("applied_at"), "2026-10-05T12:00:01Z");
  for (const key of ["approver", "approval_quote", "approved_at", "run_id"]) assert.match(map.get(key)!, /<founder fills: [^>]+>/, key);
  assert.equal(new Map(frontMatter(renderReverseClearHaltDraft(REVERSE))).get("plan_digest"), "none");
});

test("the reverse draft's body names the reason, the namespace, the kind and the re-plan outcome, and no skip", () => {
  const draft = renderReverseClearHaltDraft(REVERSE);
  const body = draft.slice(draft.indexOf("\n---\n") + 5);
  assert.match(body, /reverse-clear-halt on preview cleared a HALTED reverse mirror whose reason was mongo-write-failed\.11000 in gogocash\.users \(halt kind rejection\)/);
  assert.match(body, /planned every kept document, and the read-only Mongo checks passed/);
  assert.match(body, /No outbox row was skipped or deleted/);
  assert.match(renderReverseClearHaltDraft({ ...REVERSE, probe: "planned-unchecked" }), /could not evaluate/);
  assert.match(renderReverseClearHaltDraft({ ...REVERSE, probe: "no-rows", haltKind: "transient" }), /found no kept row, which this halt kind allows/);
  assert.match(renderReverseClearHaltDraft({ ...REVERSE, ns: null }), /whose reason was mongo-write-failed\.11000 \(halt kind/);
  assert.match(renderReverseClearHaltDraft({ ...REVERSE, haltKind: null }), /halt kind not recorded/);
});

test("reverse draft values the ledger would reject are reported by name and refused by the renderer", () => {
  const cases: Array<[Partial<ReverseClearHaltDraftInput>, RegExp]> = [
    [{ reason: "mongo-write-failed.0123456789abcdef01234567" }, /24-hex id/],
    [{ ns: "gogocash.bridge.railway.internal" }, /internal hostname/],
    [{ reason: "MongoWriteFailed" }, /reason: wrong shape/],
    [{ reason: "mongo-write-failed.has space" }, /reason: wrong shape/],
    [{ ns: "no-dot" }, /namespace: wrong shape/],
    [{ ns: "gogocash.users x" }, /namespace: wrong shape/],
    [{ haltKind: "apply" as never }, /halt kind: wrong shape/],
    [{ probe: "applied" as never }, /probe: wrong shape/],
    [{ operator: "Upper" }, /operator: wrong shape/],
    [{ environment: "staging" as never }, /environment: wrong shape/],
    [{ appliedAt: "2026-02-30T12:00:01Z" }, /applied_at: wrong shape/],
    [{ planDigest: "none" }, /plan_digest: wrong shape/],
  ];
  for (const [change, rule] of cases) {
    const input = { ...REVERSE, ...change };
    const problems = reverseClearHaltDraftProblems(input);
    assert.ok(problems.some((problem) => rule.test(problem)), `${JSON.stringify(Object.keys(change))}: ${problems.join("; ")}`);
    assert.throws(() => renderReverseClearHaltDraft(input), TypeError);
    for (const value of Object.values(change)) {
      if (typeof value === "string" && value.length > 6) assert.ok(!problems.join(" ").includes(value), "a problem never quotes the value");
    }
  }
  assert.deepEqual(reverseClearHaltDraftProblems(REVERSE), []);
});
