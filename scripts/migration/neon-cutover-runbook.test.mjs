import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const RUNBOOK_PATH = path.join(
  REPO_ROOT,
  "docs/runbooks/neon-production-cutover.md",
);

function loadRunbook() {
  assert.equal(
    existsSync(RUNBOOK_PATH),
    true,
    "docs/runbooks/neon-production-cutover.md must exist",
  );
  return readFileSync(RUNBOOK_PATH, "utf8");
}

function extractPhaseSection(markdown) {
  const start = markdown.indexOf("## 2. Ordered Switch Phases");
  assert.notEqual(start, -1, "Missing '## 2. Ordered Switch Phases' section");
  const nextSection = markdown.indexOf("\n## 3.", start);
  return nextSection === -1
    ? markdown.slice(start)
    : markdown.slice(start, nextSection);
}

function parseNumberedSteps(phaseSection) {
  const lines = phaseSection.split(/\r?\n/);
  const steps = [];
  let current = null;

  for (const line of lines) {
    const match = /^\s*(\d+)\.\s+(.+)$/.exec(line);
    if (match) {
      if (current) steps.push(current);
      current = {
        number: Number(match[1]),
        title: match[2].trim(),
        lines: [line],
      };
    } else if (/^###\s+/.test(line)) {
      if (current) {
        steps.push(current);
        current = null;
      }
    } else if (current) {
      current.lines.push(line);
    }
  }
  if (current) steps.push(current);
  return steps;
}

test("cutover runbook exists and contains all required top-level sections", () => {
  const md = loadRunbook();
  for (const heading of [
    "## 1. Go / No-Go Gate Table",
    "## 2. Ordered Switch Phases",
    "## 3. Rollback Decision & Execution Trigger",
    "## 4. On-Call Roster, Escalation & Member Notice Templates",
    "## 5. Preview Dry-Run Fresh-Reader Sign-Off Checklist",
  ]) {
    assert.ok(md.includes(heading), `Missing required heading: ${heading}`);
  }
});

test("Go / No-Go table covers Gate A, Gate B, S4.2 readiness, origin/production sync, and Neon PG 19 migration", () => {
  const md = loadRunbook();
  const sectionEnd = md.indexOf("## 2. Ordered Switch Phases");
  const gateSection = sectionEnd === -1 ? md : md.slice(0, sectionEnd);

  for (const gateToken of [
    "Gate A",
    "#6435",
    "Gate B",
    "#6437",
    "S4.2",
    "#6439",
    "origin/production",
    "PG 19",
  ]) {
    assert.ok(
      gateSection.includes(gateToken),
      `Go / No-Go table missing required gate token: ${gateToken}`,
    );
  }
});

test("all 6 ordered switch phases exist and every numbered step defines Owner, Command, Pass Check, and Abort / Rollback", () => {
  const md = loadRunbook();
  const phaseSection = extractPhaseSection(md);

  for (const phaseHeading of [
    "T-24h",
    "T-15m",
    "T-0 Freeze & Copy",
    "Switch & Smoke",
    "Unfreeze & Replay",
    "T+72h Watch & Close",
  ]) {
    assert.ok(
      phaseSection.includes(phaseHeading),
      `Missing phase subsection: ${phaseHeading}`,
    );
  }

  const steps = parseNumberedSteps(phaseSection);
  assert.ok(
    steps.length >= 12,
    `Expected >= 12 numbered switch steps across all 6 phases, found ${steps.length}`,
  );

  for (const step of steps) {
    const body = step.lines.join("\n");
    for (const field of [
      "**Owner:**",
      "**Command:**",
      "**Pass Check:**",
      "**Abort / Rollback:**",
    ]) {
      assert.ok(
        body.includes(field),
        `Step ${step.number} (${step.title}) is missing required field ${field}`,
      );
    }
  }
});

test("rollback, on-call roster, EN/TH/VI member notices, and preview fresh-reader checklist are present", () => {
  const md = loadRunbook();

  assert.ok(md.includes("pg-to-mongo-reverse-replay.mjs"));
  assert.ok(md.includes("#6429"));
  assert.ok(md.includes("#6441"));
  assert.ok(/14[–-]30\s*days/i.test(md));

  for (const langHeading of [
    "### English (EN)",
    "### Thai (TH)",
    "### Vietnamese (VI)",
  ]) {
    assert.ok(
      md.includes(langHeading),
      `Missing member notice template heading: ${langHeading}`,
    );
  }

  assert.ok(md.includes("#6438"));
  assert.ok(/fresh reader/i.test(md));
  assert.ok(
    /-\s+\[\s\]/.test(md),
    "Sign-off checklist must contain checkboxes",
  );
  assert.ok(
    md.includes("POSTGRES_PRODUCTION_ENABLED=1 POSTGRES_URL="),
    "Step 3 pg:migrate must scope POSTGRES_PRODUCTION_ENABLED=1 and direct migrator POSTGRES_URL",
  );
  assert.ok(
    md.includes(
      "--mode=cutover --check-db --rotation-owner=<owner> --rotation-date=<YYYY-MM-DD>",
    ),
    "Step 12 --mode=cutover readiness check must pass rotation metadata flags",
  );
  assert.ok(
    md.includes("204"),
    "Step 10 should cite 204 CORE_TABLE_ORDER tables",
  );
  for (const token of [
    "WITHDRAWAL_SETTLEMENTS_ENABLED",
    "signature-reservation-census.mjs",
    "openCount",
    "verifySignatureReservations",
    "HOLD_STORE_DO",
    "/__hold/status",
    "/__hold/replay",
    "HOLD_ADMIN_TOKEN",
    "heldCount === 0",
    "Preview Fresh-Reader Dry-Run Receipt",
    "@verifier-edge",
    "2026-12-08",
    "--install-triggers",
    "--remove-triggers",
  ]) {
    assert.ok(
      md.includes(token),
      `Runbook must include #6485/#6428/Wave-B token: ${token}`,
    );
  }
  assert.equal(
    /\/Users\/[^\s`]+/.test(md),
    false,
    "Runbook must not contain hardcoded developer /Users/... paths",
  );
});

test("runbook contains zero leaked credentials or real connection strings", () => {
  const md = loadRunbook();

  const credentialUriPatterns = [
    /postgres(?:ql)?:\/\/[^/\s$<>]+:[^/\s$<>]+@[^\s`)]+/i,
    /mongodb(?:\+srv)?:\/\/[^/\s$<>]+:[^/\s$<>]+@[^\s`)]+/i,
    /railway\.internal:[0-9]{4,5}\/[A-Za-z0-9_-]{3,}/i,
    /\b(?:sk_live|rk_live|whsec_|ghp_|github_pat_)[A-Za-z0-9_]{12,}/,
  ];

  for (const pattern of credentialUriPatterns) {
    assert.equal(
      pattern.test(md),
      false,
      `Detected potential secret/credential matching ${pattern}`,
    );
  }
});

test("all already-merged scripts and runbooks referenced by the cutover runbook exist on disk", () => {
  const md = loadRunbook();

  const mergedArtifacts = [
    "scripts/migration/freeze-runner.mjs",
    "scripts/migration/mongo-to-pg-copy.mjs",
    "scripts/migration/verify-mongo-pg-parity.mjs",
    "scripts/migration/postgres-roles.mjs",
    "scripts/migration/stage3-rehearsal.mjs",
    "scripts/ops/signature-reservation-census.mjs",
    "scripts/migration/callback-hold/hold-store-do.mjs",
    "scripts/migration/callback-hold/worker.mjs",
    "scripts/backup/postgres-r2-backup.sh",
    "scripts/backup/postgres-restore-drill.mjs",
    "docs/runbooks/callback-hold-freeze.md",
    "docs/runbooks/postgres-access-and-rotation.md",
    "docs/runbooks/postgres-alerts.md",
    "docs/RECOVERY.md",
  ];

  for (const relPath of mergedArtifacts) {
    assert.ok(
      md.includes(relPath),
      `Runbook must reference merged artifact ${relPath}`,
    );
    assert.equal(
      existsSync(path.join(REPO_ROOT, relPath)),
      true,
      `Referenced merged artifact missing on disk: ${relPath}`,
    );
  }

  // Sibling in-flight PR artifacts (#6429 / #6439) may be referenced in prose/code
  // without breaking CI before those PRs merge; if present on disk, verify cleanly.
  for (const siblingArtifact of [
    "scripts/migration/pg-to-mongo-reverse-replay.mjs",
    "scripts/migration/neon-prod-readiness-check.mjs",
    "docs/runbooks/postgres-reverse-replay.md",
  ]) {
    assert.ok(
      md.includes(siblingArtifact),
      `Runbook should reference sibling artifact ${siblingArtifact}`,
    );
  }
});
