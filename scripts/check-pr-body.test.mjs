import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  DO_NOT_MERGE_LABEL,
  evaluatePrBody,
  findPrBodyViolations,
  loadPrContext,
  main,
  stripCodeSpans,
} from "./check-pr-body.mjs";

test("Refs #N and a clean body pass", () => {
  const body = [
    "## Summary",
    "Adds a PR body lint.",
    "",
    "Refs #3009",
    "Refs #3103",
  ].join("\n");
  assert.deepEqual(evaluatePrBody({ body }), { ok: true, errors: [] });
  assert.deepEqual(findPrBodyViolations(body), []);
});

test("empty body passes", () => {
  assert.equal(evaluatePrBody({ body: "" }).ok, true);
  assert.equal(evaluatePrBody({ body: null }).ok, true);
});

test("positive closing keywords fail for #N, owner/repo#N, and issue URLs", () => {
  const samples = [
    "Closes #3009",
    "closes: #3009",
    "This Fixed #12 and moved on.",
    "resolve mygogocash/gogocash-monorepo#3103",
    "Fixes https://github.com/mygogocash/gogocash-monorepo/issues/3103",
    "Resolved https://github.com/mygogocash/gogocash-monorepo/pull/3334",
  ];
  for (const body of samples) {
    const result = evaluatePrBody({ body });
    assert.equal(result.ok, false, body);
    assert.ok(
      result.errors.some((e) => /Closing keyword/i.test(e)),
      result.errors.join("\n"),
    );
  }
});

test("negated closing forms still fail (GitHub closes anyway)", () => {
  const samples = [
    "Does not close #3103",
    "doesn't fix #3009",
    "Don’t fix #3009",
    "not closing #3103",
    "This does NOT resolve #12",
    "We are not fixing https://github.com/mygogocash/gogocash-monorepo/issues/3103",
  ];
  for (const body of samples) {
    const result = evaluatePrBody({ body });
    assert.equal(result.ok, false, body);
    assert.ok(result.errors.some((e) => /Closing keyword/i.test(e)), body);
  }
});

test("do-not-merge prose markers fail and name the draft/label alternative", () => {
  const samples = [
    "Do not merge",
    "DO NOT MERGE until review",
    "don't merge this",
    "Don’t merge yet",
    "Please stay draft",
    "keep draft for now",
    "not ready to merge",
  ];
  for (const body of samples) {
    const result = evaluatePrBody({ body });
    assert.equal(result.ok, false, body);
    assert.ok(result.errors.some((e) => /Do-not-merge marker/i.test(e)), body);
    assert.ok(
      result.errors.some((e) => /draft state|`do-not-merge` label/i.test(e)),
      result.errors.join("\n"),
    );
  }
});

test("fenced and inline code that quote the rule are ignored", () => {
  const body = [
    "Documents the rule.",
    "",
    "```md",
    "Does not close #3103",
    "Do not merge",
    "```",
    "",
    "Authors must never write `Closes #3009` or `do not merge`.",
    "",
    "Refs #3009",
  ].join("\n");
  assert.equal(evaluatePrBody({ body }).ok, true);
  const stripped = stripCodeSpans(body);
  assert.doesNotMatch(stripped, /Closes #3009/);
  assert.doesNotMatch(stripped, /Do not merge/);
});

test("closing keyword outside a fence still fails when a fence is present", () => {
  const body = ["```", "example", "```", "", "Closes #1"].join("\n");
  assert.equal(evaluatePrBody({ body }).ok, false);
});

test("do-not-merge label fails when present", () => {
  const result = evaluatePrBody({
    body: "Refs #3009",
    labels: [{ name: DO_NOT_MERGE_LABEL }],
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes(DO_NOT_MERGE_LABEL)));
});

test("other labels and string label lists are fine", () => {
  assert.equal(
    evaluatePrBody({ body: "Refs #1", labels: ["automerge", { name: "needs-review" }] })
      .ok,
    true,
  );
});

test("loadPrContext reads PR_BODY / PR_LABELS fixtures", () => {
  assert.deepEqual(
    loadPrContext({ PR_BODY: "Refs #1", PR_LABELS: "automerge, needs-review" }),
    { body: "Refs #1", labels: ["automerge", "needs-review"] },
  );
});

test("loadPrContext reads GITHUB_EVENT_PATH pull_request payload", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-body-"));
  const eventPath = join(dir, "event.json");
  writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: {
        body: "Refs #3009",
        labels: [{ name: "automerge" }],
      },
    }),
  );
  try {
    assert.deepEqual(loadPrContext({ GITHUB_EVENT_PATH: eventPath }), {
      body: "Refs #3009",
      labels: [{ name: "automerge" }],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main exits 0 on a clean event payload and 1 on violations", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-body-main-"));
  const cleanPath = join(dir, "clean.json");
  const dirtyPath = join(dir, "dirty.json");
  writeFileSync(
    cleanPath,
    JSON.stringify({ pull_request: { body: "Refs #3009", labels: [] } }),
  );
  writeFileSync(
    dirtyPath,
    JSON.stringify({
      pull_request: {
        body: "Does not close #3103\nDo not merge",
        labels: [{ name: DO_NOT_MERGE_LABEL }],
      },
    }),
  );
  const logs = [];
  const errors = [];
  const io = {
    log: (msg) => logs.push(msg),
    error: (msg) => errors.push(msg),
  };
  try {
    assert.equal(main({ GITHUB_EVENT_PATH: cleanPath }, io), 0);
    assert.equal(main({ GITHUB_EVENT_PATH: dirtyPath }, io), 1);
    assert.ok(errors.some((e) => e.includes("Closing keyword")));
    assert.ok(errors.some((e) => e.includes("Do-not-merge marker")));
    assert.ok(errors.some((e) => e.includes(DO_NOT_MERGE_LABEL)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("main exits 2 when no body source is available", () => {
  const errors = [];
  assert.equal(main({}, { log() {}, error: (msg) => errors.push(msg) }), 2);
  assert.ok(errors.some((e) => /No PR body source/i.test(e)));
});
