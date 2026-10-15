// The W1 S5 runbook and the docs that link it (design B1-B12). These tests read
// the committed text. They never run a command the runbook shows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { SQL_STEPS } from "../w1-s5/plan.mjs";
import { KEYCHAIN_DB } from "../w1-s5/credential.mjs";
import { KEYCHAIN_RAILWAY } from "../w1-s5/rotate.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..");
const read = (relative) => readFileSync(join(ROOT, relative), "utf8");
const RUNBOOK = read("docs/migration/w1-s5-runbook.md");
const fences = [...RUNBOOK.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((match) => match[1]);
const fencedLines = fences.flatMap((block) => block.split("\n"));
const section = (number) => {
  const start = RUNBOOK.indexOf(`## ${number}. `);
  const next = RUNBOOK.indexOf(`## ${number + 1}. `);
  return RUNBOOK.slice(start, next === -1 ? undefined : next);
};

const SUBCOMMAND_FLAGS = {
  plan: ["--draft", "--expect-target"],
  fingerprint: ["--conn-stdin"],
  db: ["--preflight", "--apply", "--expect-target", "--confirm-plan-digest", "--draft", "--conn-stdin"],
  "roles-diff": ["--expect-target", "--conn-stdin", "--providers", "--out"],
  "hyperdrive-verify": ["--worker", "--expect-target"],
  rotate: ["--railway-auth", "--dry-run", "--apply"],
};

test("B1: the nine headings are exact and in order", () => {
  const headings = RUNBOOK.split("\n").filter((line) => line.startsWith("## "));
  assert.deepEqual(headings, [
    "## 1. Status, scope and who runs what",
    "## 2. Preconditions and founder decisions",
    "## 3. The credential path",
    "## 4. The SQL apply order",
    "## 5. roles:diff",
    "## 6. Hyperdrive, one config per Worker, caching disabled",
    "## 7. Worker settings are reviewed vars",
    "## 8. Rotating the admin session secret (gap 9)",
    "## 9. Ledger steps",
  ]);
});

test("B2: the section 4 table lists the SQL steps in the kit's order, and names both prechecks", () => {
  const rows = section(4)
    .split("\n")
    .filter((line) => /^\| `(draft:|roles|hand-off)/.test(line))
    .map((line) => line.split("|").map((cell) => cell.trim()));
  assert.deepEqual(rows.map((cells) => cells[1].replaceAll("`", "")), SQL_STEPS.map((step) => step.id));
  assert.deepEqual(rows.map((cells) => cells[2].replaceAll("`", "")), SQL_STEPS.map((step) => step.file));
  assert.match(section(4), /load-window-closed/);
  assert.match(section(4), /bridge-schema/);
});

test("B3: every psql line follows the kit's rules, no line holds a password or a URL, and PGDATABASE is the bare name", () => {
  const psql = [...fencedLines, ...section(4).split("\n")].filter((line) => line.includes("psql -X"));
  assert.ok(psql.length >= SQL_STEPS.length, "every step has a psql line");
  for (const line of psql) {
    assert.match(line, /-v ON_ERROR_STOP=1 -d "\$PGDATABASE" -f packages\/db\/\S+\.sql/);
    assert.equal(/PGPASSWORD|password=|:\/\//.test(line), false, line);
  }
  assert.match(section(4), /PGDATABASE` holds the bare database name `gogocash-preview`|PGDATABASE holds the bare database name `gogocash-preview`/);
  assert.match(section(4), /No `PG\*` variable ever holds a URL/);
  for (const line of fencedLines) {
    assert.equal(/PG[A-Z]+=\S*:\/\//.test(line), false, line);
  }
});

test("B4: no fenced line runs a hyperdrive create or update, or a secret put", () => {
  for (const line of fencedLines) {
    assert.equal(/wrangler (hyperdrive (create|update)|secret put)/.test(line), false, line);
  }
});

test("B5: section 6 names both configs, caching disabled, verify-full, hyperdrive-verify and the existing-config check, and never max_age", () => {
  const body = section(6);
  for (const token of ["gogocash-customer-api-preview", "gogocash-admin-api-preview", "customer_rw", "admin_rw", "caching disabled", "verify-full", "hyperdrive-verify", "wrangler hyperdrive list"]) {
    assert.ok(body.includes(token), token);
  }
  assert.equal(body.includes("max_age"), false);
});

test("B6: section 8 names the contract sources, both Workers, the deploy order, the smoke checks, the values file, knownGood, agents, and both auth paths", () => {
  const body = section(8);
  for (const token of [
    "`ROTATED`",
    "`GENERATION_VARS`",
    "apps/admin-api/env-parity.json",
    "Nest",
    "the Worker",
    "before Nest goes live",
    "(e)",
    "S6",
    "remove `JWT_ADMIN_SECRET` from the preview values file",
    "knownGood",
    "Agents never run `rotate`",
    "--railway-auth login",
    "--railway-auth keychain",
  ]) {
    assert.ok(body.includes(token), token);
  }
  assert.match(body, /[Ss]moke/);
});

test("B7: every CLI invocation in the runbook names a known subcommand and only its allowed flags", () => {
  const invocations = [...RUNBOOK.matchAll(/node scripts\/migration\/w1-s5-preview\.mjs ([^\s]+)([^\n`]*)/g)];
  assert.ok(invocations.length >= 8, "the runbook shows the commands");
  for (const [, subcommand, rest] of invocations) {
    assert.ok(Object.hasOwn(SUBCOMMAND_FLAGS, subcommand), subcommand);
    for (const token of rest.split(/\s+/).filter((part) => part.startsWith("--"))) {
      assert.ok(SUBCOMMAND_FLAGS[subcommand].includes(token), `${subcommand} ${token}`);
    }
  }
});

test("B8: the README links both new docs, and the D4-P run runbook's section 0 row links the S5 runbook", () => {
  const readme = read("docs/migration/README.md");
  assert.ok(readme.includes("](./w1-s5-runbook.md)"));
  assert.ok(readme.includes("](./webhook-edge-rules.md)"));
  const d4p = read("docs/migration/d4p-run-runbook.md");
  const row = d4p.split("\n").find((line) => line.includes("(./w1-s5-runbook.md)"));
  assert.ok(row !== undefined && row.startsWith("|"), "a section 0 table row links the runbook");
});

test("B9: each founder decision F-S5-1 to F-S5-12 appears with its gate", () => {
  for (let number = 1; number <= 12; number += 1) {
    assert.match(RUNBOOK, new RegExp(`F-S5-${number} \\(Gate [12]`), `F-S5-${number}`);
  }
});

test("B10: the Keychain item names appear verbatim, matching the kit's constants, and section 3 holds the value shape", () => {
  for (const name of [KEYCHAIN_DB.service, KEYCHAIN_DB.account, KEYCHAIN_RAILWAY.service, KEYCHAIN_RAILWAY.account, "KEYCHAIN_DB", "KEYCHAIN_RAILWAY"]) {
    assert.ok(RUNBOOK.includes(name), name);
  }
  assert.match(section(3), /Value shape: `postgresql:\/\/<role>:<percent-encoded password>@<host>:5432\/gogocash-preview\?sslmode=verify-full`/);
});

test("B11: the links to the preview runbook and the D4-P runbooks are present", () => {
  for (const link of [
    "../cloudflare-migration/preview-runbook.md#2-how-preview-versions-are-uploaded",
    "../cloudflare-migration/preview-runbook.md#identity-known-good-versions-and-rollback-p1-delivery",
    "./d4p-run-runbook.md#5-the-load-gate-2",
    "./d4p-run-runbook.md#6-bridge-init-run-and-lag-0-p5-gate-2",
  ]) {
    assert.ok(RUNBOOK.includes(`(${link})`), link);
  }
});

test("B12: section 1 lists every section 0 non-goal of the design", () => {
  const body = section(1);
  for (const item of ["bridge", "seed", "shadow", "uniques", "7-day", "spike", "Worker settings", "uploads and deploys", "WAF", "canary"]) {
    assert.ok(body.includes(item), item);
  }
});

test("B13: section 5 reads a FAIL by when it ran: the owner roles are missing before db --apply, and agent_preview is extra until F-S5-10 lands", () => {
  const body = section(5);
  for (const token of [
    "`roles.sql` has not run",
    "is a real failure",
    "packages/db/test/role-diff-fixtures/preview-2026-10-07.json",
    "extra_roles",
    "extra_memberships",
    "agent_preview",
    "provider-roles.json",
    "provider-roles.preview.json",
    "--providers",
    "F-S5-10",
  ]) {
    assert.ok(body.includes(token), token);
  }
  assert.equal(body.includes("expected preview result until F-S5-10"), false, "the old wording is gone");
  assert.equal(body.includes("until F-S5-10 is decided. The preview has no providers file yet"), false, "the old reason is gone");
});

test("B14: section 8 waits for Nest's new deployment to be SUCCESS before smoke (a), and says rotated is the signal", () => {
  const body = section(8);
  const wait = body.indexOf("Nest's new deployment is SUCCESS");
  assert.ok(wait >= 0, "the wait is named");
  assert.ok(wait < body.indexOf("- (a)"), "the wait comes before smoke (a)");
  assert.ok(body.includes("`rotated`"), "rotated is named as the signal");
  assert.ok(body.includes("Nest has not gone live"), "the failure message is named");
});
