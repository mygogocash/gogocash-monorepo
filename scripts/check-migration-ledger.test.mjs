// Contract for check-migration-ledger.mjs (#3043, plan §2.2).
//
// A ledger entry is the record that the founder approved a Gate-2 step.
// Decision D5 (detached SSH signatures) was waived on 2026-10-06: the check
// must (1) keep entries PII-free and (2) enforce field and G7 value rules.
// Entries do not need a .sig or a registered signer. Nothing here touches
// the network or a real key.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  LEDGER_ENTRIES_DIR,
  NAMESPACE,
  frontMatterFields,
  main,
  repeatedFrontMatterKeys,
  validateEntry,
  verifyLedgerTree,
} from "./check-migration-ledger.mjs";

const script = fileURLToPath(
  new URL("./check-migration-ledger.mjs", import.meta.url),
);
const repoLedger = fileURLToPath(
  new URL("../docs/migration/ledger", import.meta.url),
);
const FIXTURE_KEY = `founder namespaces="${NAMESPACE}" ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixtureFixtureFixtureFixtureFixtureFixture00`;

const ENTRY = `---
step_id: g7-spend-headroom
environment: production
plan_digest: 0123456789abcdef
operator: founder
approver: founder
approval_quote: "Record the hard limit and raise it to twice the projection."
approved_at: 2026-10-01T09:00:00Z
pre_counts: none
post_counts: none
run_id: dashboard
result: PASS
spend_limit_before_usd: none
spend_limit_usd: 1000
projected_monthly_usd: 400
alert_thresholds_pct: [75, 90]
database_alert_usd: pending-g3
database_alert_on: pending-g3
runner_region: unreported
---

Hard limit set to more than twice the projection; alerts at 75% and 90%.
`;

// The fields #3035 adds to every G7 entry, on top of the base template.
const G7_FIELDS = [
  "spend_limit_before_usd",
  "spend_limit_usd",
  "projected_monthly_usd",
  "alert_thresholds_pct",
  "database_alert_usd",
  "database_alert_on",
  "runner_region",
];

/** ENTRY with one front-matter field's value replaced. */
const withField = (field, value, text = ENTRY) =>
  text.replace(new RegExp(`^${field}:.*$`, "m"), `${field}: ${value}`);

const g7Template = fileURLToPath(
  new URL(
    "../docs/migration/ledger/templates/g7-spend-headroom.md",
    import.meta.url,
  ),
);
const g1Template = fileURLToPath(
  new URL(
    "../docs/migration/ledger/templates/g1-processor-transfer-update.md",
    import.meta.url,
  ),
);
const g3Template = fileURLToPath(
  new URL(
    "../docs/migration/ledger/templates/g3-create-prod-database.md",
    import.meta.url,
  ),
);
const w1Template = fileURLToPath(
  new URL(
    "../docs/migration/ledger/templates/w-1-synthetic-only-preview-waiver.md",
    import.meta.url,
  ),
);

// The evidence fields section 10 of the G1 checklist names, on top of the
// base template. A missing or renamed one fails the pin below.
const G1_FIELDS = [
  "dpa_counterparty",
  "revision_version",
  "effective_date",
  "content_digest",
  "runner_region",
  "bucket_regions",
  "subprocessor_channels",
  "ops_alert_check",
  "section_outcome",
  "evidence_key",
  "evidence_digest",
];
const LEDGER_BASE_FIELDS = [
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
  "result",
];
const W1_FIELDS = ["data_class", "applies_to", "revoked_if"];
const W1_ENTRY = `---
step_id: w-1-synthetic-only-preview-waiver
environment: preview
plan_digest: none
operator: founder
approver: founder
approval_quote: "Preview may proceed on synthetic data only."
approved_at: 2026-10-07T09:48:00Z
pre_counts: none
post_counts: none
run_id: dashboard
result: PASS
data_class: synthetic
applies_to: preview
revoked_if: real-data-detected
---

Preview-only synthetic waiver.
`;

/** Front-matter keys, in file order. A non-key line is dropped. */
function frontMatterKeys(text) {
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(front, "the template has front matter");
  return front[1]
    .split("\n")
    .map((line) => /^([a-z_]+):/.exec(line)?.[1])
    .filter(Boolean);
}

function ledgerDir(t) {
  const root = mkdtempSync(join(tmpdir(), "migration-ledger-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, "entries"));
  writeFileSync(join(root, "entries", ".gitkeep"), "");
  writeFileSync(join(root, "README.md"), "# Ledger\n");
  writeFileSync(
    join(root, "TEMPLATE.md"),
    readFileSync(join(repoLedger, "TEMPLATE.md"), "utf8"),
  );
  writeFileSync(
    join(root, "allowed_signers"),
    "# optional: one founder key, for a future D5 re-enable\n",
  );
  return root;
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** Filled founder approval: PASS, a real quote, an ISO time, not placeholders. */
function assertFilledFounderApproval(fields) {
  assert.equal(fields.result, "PASS");
  assert.notEqual(fields.approver, "PENDING-FOUNDER");
  assert.ok(fields.approver.trim().length > 0);
  assert.notEqual(fields.approval_quote, "PENDING-FOUNDER");
  assert.ok(fields.approval_quote.trim().length > 0);
  assert.match(fields.approved_at, ISO_UTC);
}

const rules = (result) =>
  result.violations.map(({ path, rule }) => `${path}: ${rule}`);

test("validateEntry > a complete entry is clean", () => {
  assert.deepEqual(validateEntry(ENTRY), []);
});

test("validateEntry > every required field must be present", () => {
  for (const field of [
    "plan_digest",
    "approval_quote",
    "run_id",
    "approver",
    "result",
  ]) {
    const text = ENTRY.replace(new RegExp(`^${field}:.*\\n`, "m"), "");
    assert.ok(validateEntry(text).includes(`missing ${field}`), field);
  }
  assert.ok(
    validateEntry("no front matter at all\n").includes("missing front matter"),
  );
});

test("validateEntry > step_id is a plain kebab-case id, as ops-run writes it", () => {
  // The archive rule classifies applies by the step_id prefix `purge-` or
  // `backfill-`, so a differently spelled apply must not pass the checker.
  const withStepId = (stepId) =>
    ENTRY.replace(/^step_id:.*$/m, `step_id: ${stepId}`);
  for (const stepId of [
    "Purge-identity-documents",
    "PURGE-identity-documents",
    "purge_identity_documents",
    "purge-identity-documents.v2",
    "purge--identity-documents",
    "-purge-identity-documents",
    '"purge identity documents"',
  ]) {
    assert.deepEqual(validateEntry(withStepId(stepId)), ["invalid step_id"], stepId);
  }
  for (const stepId of [
    "g7-railway-spend-limit",
    "purge-identity-documents",
    "backfill-gototrack-detection-retention",
    "decision-1-d0-timing",
    '"purge-identity-documents"',
  ]) {
    assert.deepEqual(validateEntry(withStepId(stepId)), [], stepId);
  }
  // A missing step_id is reported once, as missing.
  assert.deepEqual(validateEntry(withStepId("")), ["missing step_id"]);
});

test("validateEntry > entries never hold personal data or connection details", () => {
  for (const [value, rule] of [
    ["alice@example.test", "email"],
    ["+66812345678", "phone number"],
    ["5f1d7c3e9b1e8a0012345678", "24-hex id"],
    ["mongodb://user:pw@host/db", "connection URI"],
    ["postgresql://u@h/d", "connection URI"],
    ["mongo.railway.internal", "internal hostname"],
  ]) {
    assert.ok(validateEntry(`${ENTRY}\n${value}\n`).includes(rule), value);
  }
  // A 16-hex plan digest and a 64-hex image digest are not ObjectIds.
  assert.deepEqual(
    validateEntry(ENTRY.replace("dashboard", `sha256:${"ab".repeat(32)}`)),
    [],
  );
});

test("frontMatterFields > returns each field, trimmed and unquoted, on a null prototype", () => {
  const fields = frontMatterFields(ENTRY);
  assert.equal(Object.getPrototypeOf(fields), null);
  assert.deepEqual(Object.keys(fields), [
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
    "result",
    ...G7_FIELDS,
  ]);
  assert.equal(fields.step_id, "g7-spend-headroom");
  assert.equal(
    fields.approval_quote,
    "Record the hard limit and raise it to twice the projection.",
  );
  assert.equal(fields.approved_at, "2026-10-01T09:00:00Z");
  assert.equal(fields.result, "PASS");
});

test("frontMatterFields > trims spaces and tabs, strips one pair of quotes, keeps the first of a repeated key", () => {
  const fields = frontMatterFields(
    [
      "---",
      "applied_at:\t 2026-10-02T03:04:05Z \t",
      'quoted: ""twice""',
      'inner: a "b" c',
      "empty:",
      "result: PASS",
      "result: FAIL",
      "__proto__: x",
      "Not_A_Key: y",
      "---",
      "",
    ].join("\n"),
  );
  assert.equal(fields.applied_at, "2026-10-02T03:04:05Z");
  assert.equal(fields.quoted, '"twice"');
  assert.equal(fields.inner, 'a "b" c');
  assert.equal(fields.empty, "");
  assert.equal(fields.result, "PASS");
  assert.equal(Object.hasOwn(fields, "__proto__"), true);
  assert.equal(Object.hasOwn(fields, "Not_A_Key"), false);
});

test("frontMatterFields > returns null without front matter", () => {
  assert.equal(frontMatterFields("no front matter at all\n"), null);
  assert.equal(frontMatterFields(""), null);
  assert.equal(frontMatterFields("---\nstep_id: x\n"), null);
});

test("validateEntry > keeps its field-presence rule after the front-matter refactor", () => {
  // A key counts when its line has any non-whitespace after the colon, as
  // before frontMatterFields existed: an empty quoted value is present, a
  // blank value is not, and a later blank line does not hide an earlier value.
  const swap = (field, line) =>
    ENTRY.replace(new RegExp(`^${field}:.*$`, "m"), line);
  assert.deepEqual(
    validateEntry(swap("approval_quote", 'approval_quote: ""')),
    [],
  );
  assert.deepEqual(validateEntry(swap("run_id", "run_id:\t ")), [
    "missing run_id",
  ]);
  assert.deepEqual(validateEntry(swap("run_id", "run_id:")), [
    "missing run_id",
  ]);
  // The blank repeat is still refused, as a duplicate, never as missing.
  assert.deepEqual(validateEntry(swap("result", "result: PASS\nresult:")), [
    "duplicate result",
  ]);
  assert.deepEqual(validateEntry(swap("result", "result: PASS\r")), []);
  assert.deepEqual(validateEntry(swap("result", "Result: PASS")), [
    "missing result",
  ]);
});

test("validateEntry > a repeated front-matter field is refused, so no reader picks a different line (#3027)", () => {
  // frontMatterFields keeps the first line of a repeated key, and a YAML
  // reader the last. The archive rule finds applies by step_id and bounds
  // them by applied_at, and the census workflow gate reads result, so a
  // second line of any of them could hide an apply, date it too early or
  // turn a FAIL into a PASS. The entry's own ledger PR must fail instead.
  const swap = (field, lines) =>
    ENTRY.replace(new RegExp(`^${field}:.*$`, "m"), lines);
  const withAppliedAt = (lines) =>
    ENTRY.replace(/^approved_at:.*$/m, `$&\n${lines}`);
  // (a) A non-apply step_id ahead of the apply's.
  assert.deepEqual(
    validateEntry(
      swap("step_id", "step_id: images-off\nstep_id: purge-identity-documents"),
    ),
    ["duplicate step_id"],
  );
  // (b) An early applied_at ahead of the real one.
  assert.deepEqual(
    validateEntry(
      withAppliedAt(
        "applied_at: 2026-09-01T00:00:00Z\napplied_at: 2026-10-05T10:00:00Z",
      ),
    ),
    ["duplicate applied_at"],
  );
  assert.deepEqual(validateEntry(swap("result", "result: PASS\nresult: FAIL")), [
    "duplicate result",
  ]);
  // A key the ledger does not define is refused without being named.
  assert.deepEqual(
    validateEntry(swap("result", "result: PASS\nnote: a\nnote: b")),
    ["duplicate front-matter field"],
  );
  // One line of each is clean.
  assert.deepEqual(
    validateEntry(withAppliedAt("applied_at: 2026-10-05T10:00:00Z")),
    [],
  );
});

// #3035 (plan §2.1 G7, read through Amendment A1): a G7 entry records the
// Railway hard limit before and after the raise, the projection it was sized
// from, the alert thresholds, the database extras alert and the Depot runner
// region. A PASS must prove the 2x headroom and both alerts.
test("validateEntry > a G7 entry must carry every G7 field", () => {
  for (const field of G7_FIELDS) {
    const text = ENTRY.replace(new RegExp(`^${field}:.*\\n`, "m"), "");
    assert.ok(validateEntry(text).includes(`missing ${field}`), field);
    // An empty value is missing too, as for the base fields.
    assert.ok(
      validateEntry(withField(field, "")).includes(`missing ${field}`),
      `${field} empty`,
    );
  }
});

test("validateEntry > G7 fields must have their shape", () => {
  for (const [field, value] of [
    ["spend_limit_before_usd", "unknown"],
    ["spend_limit_usd", "1000.50"],
    ["spend_limit_usd", "-1000"],
    ["projected_monthly_usd", "none"],
    ["projected_monthly_usd", "0"],
    ["alert_thresholds_pct", "75, 90"],
    ["alert_thresholds_pct", "[75, 190]"],
    ["alert_thresholds_pct", "[]"],
    ["database_alert_usd", "soon"],
    ["database_alert_on", "neon"],
    ["runner_region", "<Depot runner region code>"],
    ["runner_region", "Region A"],
  ]) {
    assert.ok(
      validateEntry(withField(field, value)).includes(
        `g7 ${field}: wrong shape`,
      ),
      `${field}: ${value}`,
    );
  }
  // Every accepted form, in one entry.
  let text = withField("spend_limit_before_usd", "120");
  text = withField("database_alert_usd", "50", text);
  text = withField("database_alert_on", "cloudflare", text);
  text = withField("runner_region", "region-a, region-b", text);
  assert.deepEqual(validateEntry(text), []);
  assert.deepEqual(
    validateEntry(
      withField(
        "database_alert_on",
        "planetscale",
        withField("database_alert_usd", "50"),
      ),
    ),
    [],
  );
});

test("repeatedFrontMatterKeys > lists each repeated key once, in first-line order", () => {
  assert.deepEqual(repeatedFrontMatterKeys(ENTRY), []);
  assert.deepEqual(
    repeatedFrontMatterKeys(
      [
        "---",
        "applied_at: 2026-09-01T00:00:00Z",
        "step_id: images-off",
        "applied_at: 2026-10-05T10:00:00Z",
        "step_id: purge-identity-documents",
        "applied_at:",
        "Not_A_Key: y",
        "Not_A_Key: y",
        "---",
        "",
      ].join("\n"),
    ),
    ["applied_at", "step_id"],
  );
  assert.equal(repeatedFrontMatterKeys("no front matter at all\n"), null);
});

test("LEDGER_ENTRIES_DIR names this repository's entries directory", () => {
  assert.equal(LEDGER_ENTRIES_DIR, "docs/migration/ledger/entries");
  assert.equal(
    join(repoLedger, "entries"),
    fileURLToPath(new URL(`../${LEDGER_ENTRIES_DIR}`, import.meta.url)),
  );
});

test("validateEntry > the database alert is pending-g3 in both fields or in neither", () => {
  for (const [usd, on] of [
    ["pending-g3", "planetscale"],
    ["pending-g3", "cloudflare"],
    ["50", "pending-g3"],
  ]) {
    for (const result of ["PASS", "FAIL"]) {
      let text = withField("database_alert_usd", usd);
      text = withField("database_alert_on", on, text);
      text = withField("result", result, text);
      assert.ok(
        validateEntry(text).includes("g7 database alert: inconsistent"),
        `${usd} on ${on}, ${result}`,
      );
    }
  }
});

test("validateEntry > a G7 result is exactly PASS, FAIL or ABORTED", () => {
  // Any other spelling is refused, and the PASS rules still run on it, so a
  // near-PASS cannot skip the headroom and alert checks.
  for (const result of ["pass", "Pass", '"PASS"', "PASS (limit raised)"]) {
    let text = withField("result", result);
    text = withField("spend_limit_usd", "none", text);
    text = withField("alert_thresholds_pct", "[50]", text);
    const found = validateEntry(text);
    assert.ok(found.includes("g7 result: wrong shape"), result);
    for (const rule of [
      "g7 PASS: no hard limit",
      "g7 PASS: no 75% alert",
      "g7 PASS: no 90% alert",
    ]) {
      assert.ok(found.includes(rule), `${result}: ${rule}`);
    }
  }
  // A G7 entry with no result line is held to the PASS rules too.
  const unstated = withField("spend_limit_usd", "none").replace(
    "result: PASS\n",
    "",
  );
  assert.ok(validateEntry(unstated).includes("g7 PASS: no hard limit"));
});

test("validateEntry > a G7 field may appear only once", () => {
  // The repeat is refused by name, like any field the ledger defines.
  const text = ENTRY.replace(
    "spend_limit_usd: 1000\n",
    "spend_limit_usd: 1000\nspend_limit_usd: 10\n",
  );
  assert.deepEqual(validateEntry(text), ["duplicate spend_limit_usd"]);
  // A second result line cannot hide a PASS: the entry is refused as a
  // duplicate, whichever line a reader would pick.
  const hidden = withField("spend_limit_usd", "600").replace(
    "result: PASS\n",
    "result: FAIL\nresult: PASS\n",
  );
  assert.ok(validateEntry(hidden).includes("duplicate result"));
});

test("validateEntry > a G7 PASS needs a hard limit of at least twice the projection", () => {
  // Exactly 2x passes.
  assert.deepEqual(validateEntry(withField("spend_limit_usd", "800")), []);
  // The issue's rejected example: a 1.5x headroom.
  const thin = validateEntry(withField("spend_limit_usd", "600"));
  assert.ok(
    thin.includes("g7 PASS: hard limit below 2x projected spend"),
    thin.join("\n"),
  );
  assert.ok(
    !thin.join("\n").match(/\d{3}/),
    "a violation printed a dollar value",
  );
  assert.ok(
    validateEntry(withField("spend_limit_usd", "none")).includes(
      "g7 PASS: no hard limit",
    ),
  );
});

test("validateEntry > a G7 PASS needs alerts at 75% and 90%", () => {
  assert.ok(
    validateEntry(withField("alert_thresholds_pct", "[75]")).includes(
      "g7 PASS: no 90% alert",
    ),
  );
  assert.ok(
    validateEntry(withField("alert_thresholds_pct", "[50, 90]")).includes(
      "g7 PASS: no 75% alert",
    ),
  );
  assert.deepEqual(
    validateEntry(withField("alert_thresholds_pct", "[50, 75, 90]")),
    [],
  );
});

test("validateEntry > a G7 FAIL or ABORTED may record what fell short", () => {
  for (const result of ["FAIL", "ABORTED"]) {
    let text = withField("result", result);
    text = withField("spend_limit_usd", "none", text);
    text = withField("alert_thresholds_pct", "[75]", text);
    assert.deepEqual(validateEntry(text), [], result);
  }
});

test("validateEntry > the G7 rule applies to G7 steps only", () => {
  let text = withField("step_id", "g5-oplog-retention");
  for (const field of G7_FIELDS) {
    text = text.replace(new RegExp(`^${field}:.*\\n`, "m"), "");
  }
  assert.deepEqual(validateEntry(text), []);
  // Any g7-* step id is a G7 entry, whatever its suffix.
  assert.ok(
    validateEntry(withField("step_id", "g7-other", text)).includes(
      "missing spend_limit_usd",
    ),
  );
  // A step id that only starts with the characters g7 is not one.
  for (const id of ["g70-other", "g7x"]) {
    assert.deepEqual(validateEntry(withField("step_id", id, text)), [], id);
  }
  // A G7 id on a later step_id line is still a G7 entry.
  const second = text.replace(
    /^step_id:.*\n/m,
    "step_id: probe\nstep_id: g7-other\n",
  );
  const found = validateEntry(second);
  for (const field of G7_FIELDS) {
    assert.ok(found.includes(`missing ${field}`), `${field}: ${found}`);
  }
});

test("validateEntry > a step id is lowercase kebab case", () => {
  // ops-run's step ids, the ledger's own examples and the probe ops-run uses.
  // A double-quoted id is read unquoted, as frontMatterFields reads it.
  for (const id of [
    "images-on",
    "purge-identity-documents",
    "oplog-retention",
    "g0b-auth-census",
    "g7-spend-headroom",
    '"g7-spend-headroom"',
    "probe",
  ]) {
    assert.deepEqual(validateEntry(withField("step_id", id)), [], id);
  }
  for (const id of [
    "G7-spend-headroom",
    "G7",
    "'g7-spend-headroom'",
    "g7_spend_headroom",
    "Oplog-Retention",
    "oplog retention",
    "-g7",
    "g7-",
    "g7--x",
  ]) {
    assert.ok(
      validateEntry(withField("step_id", id)).includes("invalid step_id"),
      id,
    );
  }
  // A second step_id line, well formed or not, is refused as a duplicate.
  assert.ok(
    validateEntry(
      ENTRY.replace(
        "step_id: g7-spend-headroom\n",
        "step_id: g7-spend-headroom\nstep_id: G7\n",
      ),
    ).includes("duplicate step_id"),
  );
});

test("validateEntry > a G7 step id in another spelling still gets the G7 rules", () => {
  let text = ENTRY;
  for (const field of G7_FIELDS) {
    text = text.replace(new RegExp(`^${field}:.*\\n`, "m"), "");
  }
  for (const id of [
    "G7-spend-headroom",
    "G7",
    '"g7-spend-headroom"',
    "'G7'",
    "g7_spend_headroom",
  ]) {
    const found = validateEntry(withField("step_id", id, text));
    assert.ok(found.includes("missing spend_limit_usd"), `${id}: ${found}`);
  }
});

test("the G7 template carries exactly the fields an entry needs", () => {
  const template = readFileSync(g7Template, "utf8");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(template);
  assert.ok(front, "the template has front matter");
  const keys = front[1]
    .split("\n")
    .map((line) => /^([a-z_]+):/.exec(line)?.[1])
    .filter(Boolean);
  const entryKeys = /^---\n([\s\S]*?)\n---\n/
    .exec(ENTRY)[1]
    .split("\n")
    .map((line) => /^([a-z_]+):/.exec(line)[1]);
  assert.deepEqual(keys, entryKeys);
  assert.match(template, /^step_id: g7-spend-headroom$/m);
  // Unfilled placeholders never pass as a G7 entry.
  assert.ok(validateEntry(template).length > 0);
});

test("the G7 spend-headroom entry validates", () => {
  const draft = readFileSync(
    join(repoLedger, "entries", "2026-10-06-g7-spend-headroom.md"),
    "utf8",
  );
  assert.deepEqual(validateEntry(draft), []);
  const fields = frontMatterFields(draft);
  assert.equal(fields.step_id, "g7-spend-headroom");
  assert.equal(fields.spend_limit_before_usd, "40");
  assert.equal(fields.spend_limit_usd, "80");
  assert.equal(fields.projected_monthly_usd, "40");
  assert.equal(fields.alert_thresholds_pct, "[75, 90]");
  assert.equal(fields.database_alert_usd, "pending-g3");
  assert.equal(fields.database_alert_on, "pending-g3");
  assert.equal(fields.runner_region, "us-east-1");
  assert.equal(fields.result, "PASS");
});

test("the generic template sends G7 steps to the G7 template", () => {
  const template = readFileSync(join(repoLedger, "TEMPLATE.md"), "utf8");
  const stepLine = /^step_id:.*$/m.exec(template)[0];
  // Its example is not a G7 id, which the generic fields could never satisfy.
  assert.doesNotMatch(stepLine, /e\.g\. g7/i);
  assert.match(template, /templates\/g7-spend-headroom\.md/);
});

test("the G1 template is pinned and is not a signed PASS", () => {
  // A missing file throws here. A mistyped step id or evidence field fails
  // the assertions, the same way the G7 template is pinned above.
  const template = readFileSync(g1Template, "utf8");
  assert.deepEqual(frontMatterKeys(template), [
    ...LEDGER_BASE_FIELDS,
    ...G1_FIELDS,
  ]);
  assert.match(template, /^step_id: g1-processor-transfer-update$/m);
  assert.match(template, /^environment: <preview \| production>$/m);
  assert.match(template, /^plan_digest: none$/m);
  assert.match(template, /^run_id: dashboard$/m);
  assert.match(template, /^pre_counts: none$/m);
  assert.match(
    template,
    /^post_counts: <dispatch counts, or none when a memo applies>$/m,
  );
  assert.match(template, /^section_outcome: <notice section 20:/m);
  assert.match(template, /^evidence_digest: <sha256 of each filed document>$/m);
  assert.doesNotMatch(template, /^environment: (?:preview|production)$/m);
  assert.doesNotMatch(template, /^result:\s*PASS\s*$/m);
});

test("the G1 processor-transfer entries validate and are not PASS", () => {
  const names = [
    "2026-10-06-g1-processor-transfer-update-preview.md",
    "2026-10-06-g1-processor-transfer-update-production.md",
  ];
  const environments = ["preview", "production"];
  for (const [i, name] of names.entries()) {
    const text = readFileSync(join(repoLedger, "entries", name), "utf8");
    assert.deepEqual(validateEntry(text), []);
    const fields = frontMatterFields(text);
    assert.equal(fields.step_id, "g1-processor-transfer-update");
    assert.equal(fields.environment, environments[i]);
    assert.equal(fields.plan_digest, "none");
    assert.equal(fields.run_id, "dashboard");
    assert.equal(fields.pre_counts, "none");
    assert.equal(fields.post_counts, "none");
    assert.equal(fields.runner_region, "us-east-1");
    assert.equal(fields.result, "PENDING-FOUNDER");
    assert.equal(fields.approval_quote, "PENDING-FOUNDER");
    assert.equal(fields.approved_at, "PENDING-FOUNDER");
    for (const field of G1_FIELDS) {
      assert.equal(typeof fields[field], "string");
      assert.notEqual(fields[field].trim(), "");
    }
  }
});

test("the generic template sends G1 to the G1 template", () => {
  const template = readFileSync(join(repoLedger, "TEMPLATE.md"), "utf8");
  assert.match(template, /templates\/g1-processor-transfer-update\.md/);
  assert.match(template, /g1-processor-transfer-update/);
});

test("the G1 checklist points at the G1 template", () => {
  const checklist = readFileSync(
    fileURLToPath(new URL("../docs/migration/g1-checklist.md", import.meta.url)),
    "utf8",
  );
  assert.match(
    checklist,
    /\[`templates\/g1-processor-transfer-update\.md`\]\(\.\/ledger\/templates\/g1-processor-transfer-update\.md\)/,
  );
  assert.match(
    checklist,
    /founder merge of the pull request that contains the\s+preview and production entries is the approval record/,
  );
  assert.match(checklist, /PENDING-FOUNDER/);
});

test("the G3 template is pinned and is not a signed PASS", () => {
  const template = readFileSync(g3Template, "utf8");
  assert.deepEqual(frontMatterKeys(template), LEDGER_BASE_FIELDS);
  assert.match(template, /^step_id: g3-create-prod-database$/m);
  assert.match(template, /^environment: production$/m);
  assert.match(template, /^plan_digest: none$/m);
  assert.match(template, /^run_id: dashboard$/m);
  assert.match(template, /^pre_counts: none$/m);
  assert.doesNotMatch(template, /^result:\s*PASS\s*$/m);
  assert.match(template, /pscale_superuser/);
  assert.match(template, /Follow-up PR/i);
  const entries = readdirSync(join(repoLedger, "entries"));
  assert.equal(
    entries.some((name) => name.includes("g3-create-prod-database")),
    false,
  );
});

test("the generic template sends G3 to the G3 template", () => {
  const template = readFileSync(join(repoLedger, "TEMPLATE.md"), "utf8");
  assert.match(template, /templates\/g3-create-prod-database\.md/);
  assert.match(template, /g3-create-prod-database/);
});

test("the W-1 template is pinned and is not a signed PASS", () => {
  const template = readFileSync(w1Template, "utf8");
  assert.deepEqual(frontMatterKeys(template), [
    ...LEDGER_BASE_FIELDS,
    ...W1_FIELDS,
  ]);
  assert.match(template, /^step_id: w-1-synthetic-only-preview-waiver$/m);
  assert.match(template, /^environment: preview$/m);
  assert.match(template, /^plan_digest: none$/m);
  assert.match(template, /^run_id: dashboard$/m);
  assert.match(template, /^pre_counts: none$/m);
  assert.match(template, /^data_class: synthetic$/m);
  assert.match(template, /^applies_to: preview$/m);
  assert.match(template, /^revoked_if: real-data-detected$/m);
  assert.doesNotMatch(template, /^result:\s*PASS\s*$/m);
  assert.ok(validateEntry(template).length > 0);
});

test("validateEntry > a complete W-1 PASS is clean", () => {
  assert.deepEqual(validateEntry(W1_ENTRY), []);
});

test("validateEntry > a W-1 entry must carry every W-1 field", () => {
  for (const field of W1_FIELDS) {
    const text = W1_ENTRY.replace(new RegExp(`^${field}:.*\\n`, "m"), "");
    assert.ok(validateEntry(text).includes(`missing ${field}`), field);
    assert.ok(
      validateEntry(withField(field, "", W1_ENTRY)).includes(`missing ${field}`),
      `${field} empty`,
    );
  }
});

test("validateEntry > W-1 fields must have their shape and stay on preview", () => {
  for (const [field, value] of [
    ["data_class", "production-derived"],
    ["applies_to", "production"],
    ["revoked_if", "never"],
  ]) {
    assert.ok(
      validateEntry(withField(field, value, W1_ENTRY)).includes(
        `w1 ${field}: wrong shape`,
      ),
      `${field}: ${value}`,
    );
  }
  assert.ok(
    validateEntry(withField("environment", "production", W1_ENTRY)).includes(
      "w1 environment: must be preview",
    ),
  );
  assert.ok(
    validateEntry(withField("result", "pass", W1_ENTRY)).includes(
      "w1 result: wrong shape",
    ),
  );
  assert.deepEqual(
    validateEntry(withField("result", "PENDING-FOUNDER", W1_ENTRY)),
    [],
  );
  assert.deepEqual(validateEntry(withField("result", "FAIL", W1_ENTRY)), []);
});

test("validateEntry > the W-1 rule applies to W-1 steps only", () => {
  let text = withField("step_id", "g5-oplog-retention", W1_ENTRY);
  for (const field of W1_FIELDS) {
    text = text.replace(new RegExp(`^${field}:.*\\n`, "m"), "");
  }
  assert.deepEqual(validateEntry(text), []);
  assert.ok(
    validateEntry(withField("step_id", "w-1-other", text)).includes(
      "missing data_class",
    ),
  );
});

test("the W-1 synthetic-only preview waiver entry validates and is PASS", () => {
  const text = readFileSync(
    join(repoLedger, "entries", "2026-10-07-w-1-synthetic-only-preview-waiver.md"),
    "utf8",
  );
  assert.deepEqual(validateEntry(text), []);
  const fields = frontMatterFields(text);
  assert.equal(fields.step_id, "w-1-synthetic-only-preview-waiver");
  assert.equal(fields.environment, "preview");
  assert.equal(fields.data_class, "synthetic");
  assert.equal(fields.applies_to, "preview");
  assert.equal(fields.revoked_if, "real-data-detected");
  assertFilledFounderApproval(fields);
  assert.equal(fields.approver, "founder (KunanonJ)");
  assert.equal(
    fields.approval_quote,
    "Yes, draft the synthetic-only preview waiver; G1 and G2 still required for production",
  );
  assert.equal(fields.approved_at, "2026-10-07T09:48:00Z");
  assert.match(text, /Merge of this pull request confirms them/);
  assert.doesNotMatch(text, /PENDING-FOUNDER/);
});

test("the generic template sends W-1 to the W-1 template", () => {
  const template = readFileSync(join(repoLedger, "TEMPLATE.md"), "utf8");
  assert.match(template, /templates\/w-1-synthetic-only-preview-waiver\.md/);
  assert.match(template, /w-1-synthetic-only-preview-waiver/);
});

test("the d4p-preview-decisions entry validates and is PASS", () => {
  const text = readFileSync(
    join(repoLedger, "entries", "2026-10-07-d4p-preview-decisions.md"),
    "utf8",
  );
  assert.deepEqual(validateEntry(text), []);
  const fields = frontMatterFields(text);
  assert.equal(fields.step_id, "d4p-preview-decisions");
  assert.equal(fields.environment, "preview");
  assertFilledFounderApproval(fields);
  assert.equal(fields.approver, "founder (KunanonJ)");
  assert.match(
    fields.approval_quote,
    /Use the recommended defaults for K-D2–K-D9 in a ledger PR/,
  );
  assert.match(fields.approval_quote, /ok so can i setup with \$5 package\?/);
  assert.equal(fields.approved_at, "2026-10-07T09:59:00Z");
  for (const token of [
    "K-D2",
    "K-D3",
    "K-D4",
    "K-D5",
    "K-D6",
    "K-D7",
    "K-D8",
    "K-D9",
    "#3042",
    "#3046",
    "#3048",
  ]) {
    assert.match(text, new RegExp(token.replace("#", "\\#")));
  }
  assert.match(text, /founder-owned and pending/);
  assert.match(text, /K-D4 stays founder-owned and is not done/);
  assert.match(text, /Merge of this pull request confirms them/);
  assert.match(text, /OPS_RUN_G4_SOURCE=github/);
  assert.match(text, /--register-status any/);
  assert.match(text, /cluster B/);
  assert.match(text, /single node/);
  assert.match(text, /5 USD\/mo/);
  assert.match(text, /resized to cluster A/);
  assert.doesNotMatch(text, /preview cluster A, PS-5 HA/);
  assert.doesNotMatch(text, /PENDING-FOUNDER/);
  assert.match(text, /^result:\s*PASS\s*$/m);
});

test("the d4p-create-preview-database entry validates and stays PENDING-FOUNDER", () => {
  const text = readFileSync(
    join(repoLedger, "entries", "2026-10-07-d4p-create-preview-database.md"),
    "utf8",
  );
  assert.deepEqual(validateEntry(text), []);
  const fields = frontMatterFields(text);
  assert.equal(fields.step_id, "d4p-create-preview-database");
  assert.equal(fields.environment, "preview");
  assert.equal(fields.plan_digest, "none");
  assert.equal(fields.run_id, "dashboard");
  assert.equal(fields.pre_counts, "none");
  assert.equal(fields.result, "PENDING-FOUNDER");
  assert.equal(fields.approval_quote, "for #3380 please do it for me");
  assert.equal(fields.approved_at, "2026-10-07T21:15:00+07:00");
  assert.match(text, /Preview has no IP restriction by founder decision/);
  assert.match(text, /Only step 8\nremains/);
  assert.doesNotMatch(text, /PENDING-FOUNDER: confirm/);
  assert.match(text, /gogocash-preview/);
  assert.match(text, /18\.6/);
  assert.match(text, /roles\.sql/);
  assert.match(text, /sync-schema\.sql/);
  assert.match(text, /control-schema\.sql/);
  assert.match(
    text,
    /packages\/db\/test\/role-diff-fixtures\/preview-2026-10-07\.json/,
  );
});

test("the D4-P docs point at d4p-preview-decisions for K-D2 through K-D9", () => {
  const checklist = readFileSync(
    fileURLToPath(
      new URL("../docs/migration/d4p-preview-checklist.md", import.meta.url),
    ),
    "utf8",
  );
  const runbook = readFileSync(
    fileURLToPath(
      new URL("../docs/migration/d4p-run-runbook.md", import.meta.url),
    ),
    "utf8",
  );
  const program = readFileSync(
    fileURLToPath(
      new URL("../docs/migration/approved-program.md", import.meta.url),
    ),
    "utf8",
  );
  assert.match(checklist, /d4p-preview-decisions/);
  assert.match(checklist, /K-D2/);
  assert.match(checklist, /K-D3/);
  assert.match(checklist, /K-D4/);
  assert.match(checklist, /Option B \(K-D2/);
  assert.match(checklist, /PS-5 single node \(K-D2\)/);
  assert.match(checklist, /resize preview to cluster A/);
  assert.match(runbook, /d4p-preview-decisions/);
  assert.match(runbook, /K-D5/);
  assert.match(runbook, /K-D8/);
  assert.match(runbook, /K-D9 Q1/);
  assert.match(runbook, /#3042 decisions 2, 4 and 5/);
  assert.match(runbook, /resize `gogocash-preview` to cluster A/);
  assert.match(program, /amendment-a114/);
  assert.match(program, /amendment-a115/);
  assert.match(program, /d4p-preview-decisions/);
  assert.match(program, /K-D2 is preview cluster B/);
  assert.doesNotMatch(checklist, /ghcr\.io/);
  assert.doesNotMatch(runbook, /ghcr\.io/);
  assert.doesNotMatch(program, /ghcr\.io/);
});

test("the G1 checklist points at W-1 as a preview-only alternative", () => {
  const checklist = readFileSync(
    fileURLToPath(new URL("../docs/migration/g1-checklist.md", import.meta.url)),
    "utf8",
  );
  assert.match(checklist, /w-1-synthetic-only-preview-waiver/);
  assert.match(checklist, /synthetic data only/);
});

test("the G3 checklist points at the G3 template and the post-create runbook", () => {
  const checklist = readFileSync(
    fileURLToPath(new URL("../docs/migration/g3-checklist.md", import.meta.url)),
    "utf8",
  );
  assert.match(
    checklist,
    /\[`ledger\/templates\/g3-create-prod-database\.md`\]\(\.\/ledger\/templates\/g3-create-prod-database\.md\)/,
  );
  assert.match(checklist, /gogocash-prod-post-create\.md/);
});

test("the unsigned G3 draft is not a PASS entry", () => {
  const draft = readFileSync(
    fileURLToPath(
      new URL("../docs/migration/g3-create-prod-database-draft.md", import.meta.url),
    ),
    "utf8",
  );
  assert.match(draft, /^step_id: g3-create-prod-database$/m);
  assert.doesNotMatch(draft, /^result:\s*PASS\s*$/m);
  assert.match(draft, /PENDING-FOUNDER/);
  assert.match(draft, /pscale_superuser/);
});

test("verifyLedgerTree > gate templates may live under templates/", (t) => {
  const root = ledgerDir(t);
  mkdirSync(join(root, "templates"));
  writeFileSync(
    join(root, "templates", "g7-spend-headroom.md"),
    readFileSync(g7Template, "utf8"),
  );
  writeFileSync(
    join(root, "templates", "g1-processor-transfer-update.md"),
    readFileSync(g1Template, "utf8"),
  );
  assert.deepEqual(rules(verifyLedgerTree({ root })), []);

  writeFileSync(join(root, "templates", "notes.txt"), "x");
  writeFileSync(
    join(root, "templates", "leaky.md"),
    "Ask alice@example.test for the value.\n",
  );
  const found = rules(verifyLedgerTree({ root }));
  assert.ok(
    found.includes("templates/notes.txt: unexpected file"),
    found.join("\n"),
  );
  assert.ok(found.includes("templates/leaky.md: email"), found.join("\n"));
});

test("verifyLedgerTree > the generic template is held to the value rules", (t) => {
  const root = ledgerDir(t);
  appendFileSync(
    join(root, "TEMPLATE.md"),
    "Ask alice@example.test for the value.\n",
  );
  const found = rules(verifyLedgerTree({ root }));
  assert.ok(found.includes("TEMPLATE.md: email"), found.join("\n"));
});

test("verifyLedgerTree > an empty ledger with no key is clean", (t) => {
  assert.deepEqual(rules(verifyLedgerTree({ root: ledgerDir(t) })), []);
});

test("verifyLedgerTree > an entry with no registered key is clean", (t) => {
  const root = ledgerDir(t);
  writeFileSync(join(root, "entries", "2026-10-01-g7.md"), ENTRY);
  const result = verifyLedgerTree({ root });
  assert.equal(result.cannotVerify, false);
  assert.deepEqual(rules(result), []);
});

test("verifyLedgerTree > only the ledger's own files may live under it", (t) => {
  const root = ledgerDir(t);
  writeFileSync(join(root, "notes.txt"), "x");
  writeFileSync(join(root, "entries", "draft.txt"), "x");
  const found = rules(verifyLedgerTree({ root }));
  assert.ok(found.includes("notes.txt: unexpected file"), found.join("\n"));
  assert.ok(
    found.includes("entries/draft.txt: unexpected file"),
    found.join("\n"),
  );
});

test("verifyLedgerTree > a README fingerprint is optional", (t) => {
  const root = ledgerDir(t);
  writeFileSync(join(root, "README.md"), "Fingerprint: SHA256:abc\n");
  writeFileSync(join(root, "entries", "a.md"), ENTRY);
  assert.deepEqual(rules(verifyLedgerTree({ root })), []);
});

test("verifyLedgerTree > an entry needs no .sig", (t) => {
  const root = ledgerDir(t);
  writeFileSync(join(root, "allowed_signers"), `${FIXTURE_KEY}\n`);
  writeFileSync(join(root, "entries", "a.md"), ENTRY);
  assert.deepEqual(rules(verifyLedgerTree({ root })), []);
});

test("verifyLedgerTree > a leftover .sig next to its entry is allowed", (t) => {
  const root = ledgerDir(t);
  writeFileSync(join(root, "entries", "a.md"), ENTRY);
  writeFileSync(join(root, "entries", "a.md.sig"), "ssh-signature\n");
  assert.deepEqual(rules(verifyLedgerTree({ root })), []);
});

test("verifyLedgerTree > a signature with no entry fails", (t) => {
  const root = ledgerDir(t);
  writeFileSync(join(root, "entries", "a.md.sig"), "ssh-signature\n");
  assert.ok(
    rules(verifyLedgerTree({ root })).includes(
      "entries/a.md.sig: signature without an entry",
    ),
  );
});

test("verifyLedgerTree > a key, if present, is one and namespaced", (t) => {
  const two = ledgerDir(t);
  writeFileSync(
    join(two, "allowed_signers"),
    `${FIXTURE_KEY}\nsecond ${FIXTURE_KEY.slice("founder ".length)}\n`,
  );
  assert.ok(
    rules(verifyLedgerTree({ root: two })).includes(
      "allowed_signers: more than one key",
    ),
  );

  const open = ledgerDir(t);
  writeFileSync(
    join(open, "allowed_signers"),
    "founder ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFixtureFixtureFixtureFixtureFixtureFixture00\n",
  );
  assert.ok(
    rules(verifyLedgerTree({ root: open })).includes(
      `allowed_signers: key not restricted to ${NAMESPACE}`,
    ),
  );
});

test("CLI > exit codes, and values are never printed", (t) => {
  const clean = ledgerDir(t);
  const ok = spawnSync(process.execPath, [script, "--root", clean], {
    encoding: "utf8",
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /check-migration-ledger: 0 entries, clean/);

  const dirty = ledgerDir(t);
  writeFileSync(
    join(dirty, "entries", "a.md"),
    `${ENTRY}\nalice@example.test\n`,
  );
  const bad = spawnSync(process.execPath, [script, "--root", dirty], {
    encoding: "utf8",
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /entries\/a\.md: email/);
  assert.ok(
    !`${bad.stdout}${bad.stderr}`.includes("alice@example.test"),
    "a value was printed",
  );
});

test("CLI > refuses unknown arguments", () => {
  let err = "";
  const code = main({ argv: ["--fix"], err: (line) => (err += line) });
  assert.equal(code, 2);
  assert.match(err, /unknown argument/);
});

test("this repository's ledger passes", () => {
  const result = verifyLedgerTree({ root: repoLedger });
  assert.equal(result.cannotVerify, false);
  assert.deepEqual(rules(result), []);
});
