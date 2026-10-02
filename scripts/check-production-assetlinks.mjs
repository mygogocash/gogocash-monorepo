#!/usr/bin/env node

/**
 * Post-deploy proof for per-environment Digital Asset Links (#2994).
 *
 * finalize-web-routes.mjs chooses apps/app/well-known/assetlinks.production.json
 * or assetlinks.staging.json at export time. The staging file also trusts the
 * Play UPLOAD key, which signs sideloaded APKs, so it must never be served on
 * a production host. This script fetches /.well-known/assetlinks.json from
 * every production web host and fails if:
 *
 * - the response is not a direct HTTP 200 (Android does not follow redirects
 *   when it verifies App Links),
 * - the content type is not application/json,
 * - the document fails the store-preflight shape checks,
 * - any statement's relation list is not exactly handle_all_urls, or
 * - any fingerprint is missing from the committed production file.
 *
 * The check is a subset test against the checked-out production file, not a
 * byte compare. A later change that only ADDS a production fingerprint
 * therefore stays green on the scheduled run from main until it is promoted.
 *
 * Network errors and 5xx are retried. A wrong file is not, because it will not
 * fix itself. Read-only: GET requests to public URLs, no credentials.
 *
 * Usage: node scripts/check-production-assetlinks.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { validateAssetLinksDocument } from "./store-release-agent-preflight.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export const PRODUCTION_ASSETLINKS_FILE = path.join(
  repoRoot,
  "apps/app/well-known/assetlinks.production.json",
);

/** Production hosts served by the production @gogocash/mobile web artifact. */
export const PRODUCTION_ASSETLINKS_HOSTS = [
  "gogocash.co",
  "www.gogocash.co",
  "app.gogocash.co",
];

const RELATION = "delegate_permission/common.handle_all_urls";
const ATTEMPTS = 3;
const TIMEOUT_MS = 30_000;

/** @param {string} file */
export function readAllowedFingerprints(file = PRODUCTION_ASSETLINKS_FILE) {
  const document = JSON.parse(fs.readFileSync(file, "utf8"));
  return new Set(
    document.flatMap((statement) => statement.target.sha256_cert_fingerprints),
  );
}

/**
 * @param {{
 *   status: number,
 *   contentType: string | null,
 *   body: string,
 *   allowedFingerprints: Set<string>,
 * }} response
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function evaluateProductionAssetLinks({
  status,
  contentType,
  body,
  allowedFingerprints,
}) {
  if (status !== 200) {
    return {
      ok: false,
      errors: [`expected a direct HTTP 200, got HTTP ${status}`],
    };
  }
  const errors = [];
  if (!/^application\/json\b/i.test(contentType ?? "")) {
    errors.push(
      `content-type must be application/json, got ${contentType ?? "none"}`,
    );
  }

  let document;
  try {
    document = JSON.parse(body);
  } catch {
    return { ok: false, errors: [...errors, "body is not valid JSON"] };
  }

  const shape = validateAssetLinksDocument(document);
  if (!shape.ok) return { ok: false, errors: [...errors, ...shape.errors] };

  for (const [index, statement] of document.entries()) {
    const relation = statement.relation;
    if (
      !Array.isArray(relation) ||
      relation.length !== 1 ||
      relation[0] !== RELATION
    ) {
      errors.push(
        `assetlinks[${index}].relation must be exactly ["${RELATION}"], got ${JSON.stringify(relation)}`,
      );
    }
    for (const fingerprint of statement.target.sha256_cert_fingerprints) {
      if (!allowedFingerprints.has(fingerprint)) {
        errors.push(
          `assetlinks[${index}] trusts ${fingerprint}, which is not in apps/app/well-known/assetlinks.production.json (a staging or unknown signing key on a production host)`,
        );
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

/**
 * @param {{
 *   hosts?: string[],
 *   fetchImpl?: typeof fetch,
 *   productionFile?: string,
 *   retryDelayMs?: number,
 * }} [options]
 */
export async function checkProductionAssetLinks({
  hosts = PRODUCTION_ASSETLINKS_HOSTS,
  fetchImpl = fetch,
  productionFile = PRODUCTION_ASSETLINKS_FILE,
  retryDelayMs = 5_000,
} = {}) {
  const allowedFingerprints = readAllowedFingerprints(productionFile);
  const results = [];
  for (const host of hosts) {
    const url = `https://${host}/.well-known/assetlinks.json`;
    let result;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      try {
        const response = await fetchImpl(url, {
          redirect: "manual",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        result = evaluateProductionAssetLinks({
          status: response.status,
          contentType: response.headers.get("content-type"),
          body: await response.text(),
          allowedFingerprints,
        });
        if (response.status < 500) break;
      } catch (error) {
        result = {
          ok: false,
          errors: [
            `request failed: ${error instanceof Error ? error.message : String(error)}`,
          ],
        };
      }
      if (attempt < ATTEMPTS && retryDelayMs > 0) {
        await new Promise((done) => setTimeout(done, retryDelayMs));
      }
    }
    results.push({ host, url, ...result });
  }
  return results;
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return (
      fs.realpathSync(process.argv[1]) ===
      fs.realpathSync(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  const results = await checkProductionAssetLinks();
  for (const result of results) {
    if (result.ok) {
      console.log(`${result.url}: OK`);
    } else {
      for (const error of result.errors) {
        console.log(`::error::${result.url}: ${error}`);
      }
    }
  }
  process.exitCode = results.every((result) => result.ok) ? 0 : 1;
}
