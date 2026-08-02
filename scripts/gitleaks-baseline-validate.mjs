#!/usr/bin/env node

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const EXACT_FINGERPRINT =
  /^[0-9a-f]{40}:[^:*?\s]+:[a-z0-9][a-z0-9-]*:\d+$/;

export function validateGitleaksIgnore(fingerprints) {
  if (!Array.isArray(fingerprints) || fingerprints.length === 0) {
    throw new Error("Gitleaks ignore must contain exact fingerprints");
  }

  const unique = new Set();
  for (const [index, fingerprint] of fingerprints.entries()) {
    if (typeof fingerprint !== "string" || !EXACT_FINGERPRINT.test(fingerprint)) {
      throw new Error(
        `Gitleaks ignore entry ${index} is not an exact commit:path:rule:line fingerprint`,
      );
    }
    if (unique.has(fingerprint)) {
      throw new Error(`Gitleaks ignore entry ${index} is duplicated`);
    }
    unique.add(fingerprint);
  }

  const sorted = [...fingerprints].sort();
  if (sorted.some((fingerprint, index) => fingerprint !== fingerprints[index])) {
    throw new Error("Gitleaks ignore fingerprints must be sorted");
  }

  return { fingerprintCount: unique.size };
}

const DISPOSITIONS = [
  "rotate",
  "restrict",
  "revoke",
  "justified false positive",
];
const STATUSES = ["pending", "in progress", "complete", "not applicable"];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/**
 * A contiguous token long enough to be a real credential. Google API keys are
 * 39 chars, JWT segments longer. Issue links and prose do not reach 32 chars in
 * one unbroken run, so this catches a pasted value without flagging a receipt.
 */
const CREDENTIAL_SHAPED = /[A-Za-z0-9_-]{32,}/;
const FREE_TEXT_FIELDS = ["receipt", "rationale", "note"];

/**
 * Enforce that every classified fingerprint is either resolved with evidence or
 * unresolved with a deadline.
 *
 * Suppressing a fingerprint in .gitleaksignore is containment: git history is
 * immutable, so a historical hit fires forever unless suppressed. Remediation is
 * a separate claim, and it needs somewhere to live. Without this, an actionable
 * entry could sit on free-text "pending …" indefinitely and the register would
 * read identically whether or not the credential was ever rotated.
 *
 * `today` is injected so the deadline rule is testable rather than wall-clock
 * dependent.
 */
export function validateBaselineRegister(metadata, options = {}) {
  const today = options.today ?? new Date().toISOString().slice(0, 10);
  if (!ISO_DATE.test(today)) {
    throw new Error(`today must be an ISO YYYY-MM-DD date, got "${today}"`);
  }

  const entries = metadata?.fingerprints;
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error("register must classify at least one fingerprint");
  }
  if (!ISO_DATE.test(metadata.classified_at ?? "")) {
    throw new Error(
      "register must declare classified_at (YYYY-MM-DD) so deadline_policy has an anchor to measure from",
    );
  }

  let actionableOpen = 0;
  let actionableComplete = 0;
  let falsePositives = 0;
  const overdue = [];

  for (const entry of entries) {
    const id = entry?.fingerprint ?? "<entry with no fingerprint>";

    if (!DISPOSITIONS.includes(entry?.disposition)) {
      throw new Error(
        `${id}: disposition must be one of ${DISPOSITIONS.join(", ")}`,
      );
    }
    if (!STATUSES.includes(entry?.status)) {
      throw new Error(`${id}: status must be one of ${STATUSES.join(", ")}`);
    }

    for (const field of FREE_TEXT_FIELDS) {
      if (entry[field] == null) continue;
      if (typeof entry[field] !== "string" || !entry[field].trim()) {
        throw new Error(`${id}: ${field} must be a non-empty string`);
      }
      const smuggled = CREDENTIAL_SHAPED.exec(entry[field]);
      if (smuggled) {
        throw new Error(
          `${id}: ${field} must stay value-free; it contains a ${smuggled[0].length}-character credential-shaped token`,
        );
      }
    }

    if (entry.disposition === "justified false positive") {
      if (entry.status !== "not applicable") {
        throw new Error(
          `${id}: a justified false positive has nothing to remediate; status must be "not applicable"`,
        );
      }
      if (!entry.rationale) {
        throw new Error(
          `${id}: a justified false positive must record a rationale for why it is not a credential`,
        );
      }
      falsePositives += 1;
      continue;
    }

    if (entry.status === "not applicable") {
      throw new Error(
        `${id}: ${entry.disposition} is actionable and cannot be "not applicable"`,
      );
    }

    if (entry.status === "complete") {
      if (!entry.receipt) {
        throw new Error(
          `${id}: status "complete" requires a value-free receipt naming the provider-side evidence`,
        );
      }
      actionableComplete += 1;
      continue;
    }

    if (!ISO_DATE.test(entry.due_by ?? "")) {
      throw new Error(
        `${id}: an unresolved ${entry.disposition} must set due_by (YYYY-MM-DD) per deadline_policy`,
      );
    }
    if (entry.due_by < today) {
      overdue.push(`${id} (due ${entry.due_by})`);
    }
    actionableOpen += 1;
  }

  if (overdue.length > 0) {
    throw new Error(
      `${overdue.length} credential disposition(s) are overdue as of ${today}:\n  ${overdue.join("\n  ")}\n` +
        'Resolve each by setting status "complete" with a value-free receipt, ' +
        "or extend due_by in a reviewed change. Silence is not an option here by design.",
    );
  }

  return {
    total: entries.length,
    actionableOpen,
    actionableComplete,
    falsePositives,
  };
}

export function readAndValidateGitleaksIgnore(path) {
  const fingerprints = readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return validateGitleaksIgnore(fingerprints);
}

function main() {
  const ignorePath = process.argv[2] ?? ".gitleaksignore";
  const registerPath = process.argv[3] ?? ".gitleaks-baseline-metadata.json";
  const summary = readAndValidateGitleaksIgnore(ignorePath);

  // The ignore file proves shape; the register proves remediation is tracked.
  // Validating only the first is how "green scanner" came to mean "handled".
  const register = validateBaselineRegister(
    JSON.parse(readFileSync(registerPath, "utf8")),
  );

  process.stdout.write(
    `[gitleaks-baseline] fingerprints=${summary.fingerprintCount} ` +
      `classified=${register.total} ` +
      `open=${register.actionableOpen} ` +
      `complete=${register.actionableComplete} ` +
      `false-positive=${register.falsePositives}\n`,
  );
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    main();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "unknown validation failure";
    process.stderr.write(`[gitleaks-baseline] FAILED: ${message}\n`);
    process.exitCode = 1;
  }
}
