import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (path) => readFileSync(resolve(repoRoot, path), "utf8");

test("Depot DevSecOps blocks deploy branches against the redacted HEAD baseline", () => {
  const workflow = read(".depot/workflows/devsecops.yml");

  assert.match(
    workflow,
    /push:[\s\S]*branches:\s*\[main,\s*preview,\s*production\]/,
  );
  assert.match(workflow, /VERSION=8\.30\.1/);
  assert.match(workflow, /node --test scripts\/gitleaks-baseline\.test\.mjs/);
  assert.match(
    workflow,
    /ref:\s*\$\{\{\s*github\.event\.pull_request\.head\.sha\s*\|\|\s*github\.sha\s*\}\}/,
  );
  assert.doesNotMatch(
    workflow,
    /--baseline-path/,
    "raw JSON baselines retain contributor PII; exact .gitleaksignore fingerprints are auto-loaded",
  );
  assert.match(
    read(".gitleaksignore"),
    /^[0-9a-f]{40}:[^:*?\s]+:[a-z0-9][a-z0-9-]*:\d+$/m,
  );
  assert.match(workflow, /--log-opts=HEAD/);
  assert.match(workflow, /--redact=100/);
  assert.match(workflow, /^\s{2}devsecops-gate:/m);
  assert.match(workflow, /if:\s*always\(\)/);
  assert.match(workflow, /needs:\s*\[gitleaks,\s*semgrep,\s*trivy-fs,\s*hidden-code,\s*provenance\]/);
});

test("Railway apply contract preseeds rotation dependencies without printing values", () => {
  const apply = read("scripts/railway-apply-secrets.sh");
  const template = read(".env.railway.production.example");
  const preseedBlock = /^ROTATION_PRESEED_KEYS=\(\n([\s\S]*?)^\)$/m.exec(
    apply,
  )?.[1];
  assert.ok(preseedBlock, "rotation preseed key contract must exist");

  // #1707 — INVOLVE_SECRET_OLD was removed from the preseed contract with the
  // dead legacy conversion chain it fed. Requiring a variable that must no
  // longer be set would break the preseed run outright.
  const expectedPreseedKeys = [
    "ANALYTICS_ACTOR_HMAC_SECRET",
    "MEDIA_UPLOAD_SIGNING_SECRET",
    "INVOLVE_SECRET",
  ];
  assert.deepEqual(
    preseedBlock
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
    expectedPreseedKeys,
  );

  for (const name of expectedPreseedKeys) {
    assert.match(template, new RegExp(`^${name}=$`, "m"));
  }

  assert.match(
    apply,
    /for key in "\$\{ROTATION_PRESEED_KEYS\[@\]\}"; do\s+queue_var "\$API_SERVICE" "\$key"/,
  );
  assert.doesNotMatch(apply, /echo\s+["']?\$\{?!key\b/);
  assert.match(
    apply,
    /railway variable set[\s\S]*--stdin[\s\S]*--skip-deploys/,
  );
  assert.match(apply, /redeploy_staged_services/);
  assert.doesNotMatch(apply, /--set\s+"\$\{key\}=\$\{value\}"/);
});

test("rotation runbook marks the Railway steps historical and keeps GCP as rollback only", () => {
  const runbook = read("docs/secret-rotation-539.md");

  // Production moved to Cloudflare Workers and Containers on 10 Dec 2026, so the
  // Railway steps no longer rotate a live secret. Pin the banner's key sentence
  // exactly (blockquote markers and line wraps dropped) and require it above the
  // first section, so deleting or burying the banner fails.
  const bannerSentence =
    "The Railway steps below are historical and no longer rotate a live secret.";
  const preamble = runbook
    .split(/^## /m)[0]
    .replace(/^>[ \t]?/gm, "")
    .replace(/\s+/g, " ");
  assert.ok(
    preamble.includes(bannerSentence),
    `runbook banner above the first section must say: ${bannerSentence}`,
  );
  assert.match(runbook, /Cloud Run.*rollback/i);
  // #1707 — the runbook keeps the name only to say it was removed.
  assert.match(runbook, /INVOLVE_SECRET_OLD[\s\S]{0,400}removed/);
  assert.match(runbook, /ANALYTICS_ACTOR_HMAC_SECRET/);
  assert.match(runbook, /MEDIA_UPLOAD_SIGNING_SECRET/);
  assert.match(runbook, /before (?:either )?JWT/i);
  assert.match(runbook, /provider-side\s+restriction\/revocation receipt/i);
  assert.doesNotMatch(runbook, /GCP Secret Manager for prod/);
});
