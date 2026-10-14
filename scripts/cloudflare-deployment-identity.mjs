#!/usr/bin/env node

/**
 * Check that a registered Cloudflare Worker serves one tagged version at 100%.
 *
 * The sibling of railway-deployment-identity.mjs (migration P1). It reads the
 * platform record itself, through wrangler --json and an injected runner, and
 * prints one PASS line on success. Identity proves which tagged version serves
 * traffic. It does not prove that the version works: smoke-test a version
 * before it is recorded as known-good.
 */

import { pathToFileURL } from "node:url";

import {
  ACCOUNT_ID_PATTERN,
  SHA_PATTERN,
  VERSION_ID_PATTERN,
  createWranglerRunner,
  installedWranglerVersion,
  loadWorkerRegistry,
  readWranglerPin,
  sanitize,
  validateWorkerRegistry,
} from "./cloudflare-workers.mjs";

const PREFIX = "[cloudflare-deployment]";

const isString = (value) => typeof value === "string";
const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const matches = (pattern, value) => isString(value) && pattern.test(value);
const messageOf = (error) =>
  error instanceof Error ? error.message : "unknown failure";

// Runs one wrangler --json call. A runner error propagates unchanged; output
// that is not JSON becomes a short error that names only the subcommand.
function parseJson(run, args) {
  const stdout = run(args);
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(`wrangler ${args[0]} ${args[1]} --json did not print JSON`);
  }
}

export function readVersion({ worker, versionId, run }) {
  return parseJson(run, [
    "versions",
    "view",
    versionId,
    "--name",
    worker,
    "--json",
  ]);
}

export function readDeploymentStatus({ worker, run }) {
  return parseJson(run, ["deployments", "status", "--name", worker, "--json"]);
}

// Reads the active deployment, then its one version. A deployment that does not
// list exactly one well-formed version skips the version read, and
// validateDeploymentIdentity reports the reason.
export function readDeploymentState({ worker, run }) {
  const deployment = readDeploymentStatus({ worker, run });
  const versions = deployment?.versions;
  const single =
    Array.isArray(versions) &&
    versions.length === 1 &&
    matches(VERSION_ID_PATTERN, versions[0]?.version_id)
      ? versions[0].version_id
      : null;
  const version =
    single === null ? null : readVersion({ worker, versionId: single, run });
  return { deployment, version };
}

// Returns the identity of the single version that serves 100% under the
// expected tag. It throws at the first failing check.
export function validateDeploymentIdentity(
  { deployment, version },
  { worker, lane, expectedSha, expectedVersionId },
) {
  if (!matches(SHA_PATTERN, expectedSha)) {
    throw new Error("the expected SHA must be 40 lowercase hex characters");
  }
  if (!isPlainObject(deployment) || !Array.isArray(deployment.versions)) {
    throw new Error("deployment status is missing its versions");
  }
  const { versions } = deployment;
  if (versions.length === 0) {
    throw new Error(`${worker} has no active deployment`);
  }
  if (versions.length > 1) {
    throw new Error(
      `${worker} splits traffic across ${versions.length} versions; identity needs one version at 100%`,
    );
  }
  const [active] = versions;
  if (!matches(VERSION_ID_PATTERN, active?.version_id)) {
    throw new Error("the active version id is malformed");
  }
  const id = active.version_id;
  if (active.percentage !== 100) {
    throw new Error(
      `the active version carries ${sanitize(active.percentage)}% of traffic; identity needs 100%`,
    );
  }
  if (expectedVersionId !== undefined && id !== expectedVersionId) {
    throw new Error(`${worker} serves ${id}, not the expected ${expectedVersionId}`);
  }
  if (!isPlainObject(version) || version.id !== id) {
    throw new Error(`versions view did not return the active version ${id}`);
  }
  const tag = version.annotations?.["workers/tag"];
  if (!isString(tag) || tag === "") {
    throw new Error(
      `the active version ${id} has no tag (uploaded without --tag, or created by a secret change)`,
    );
  }
  if (tag !== expectedSha) {
    throw new Error(
      `the active version ${id} is tagged ${sanitize(tag)}, not ${expectedSha}`,
    );
  }
  return { worker, lane, versionId: id, sha: expectedSha };
}

// Returns the exit code: 0 PASS, 1 FAIL, 2 refused before any Cloudflare call.
// makeRunner is required, so no test can reach the real wrangler by accident.
export function main({
  env,
  stdout,
  stderr,
  makeRunner,
  registry,
  installedVersion,
}) {
  if (typeof makeRunner !== "function") {
    throw new TypeError(
      "main needs makeRunner (the CLI passes createWranglerRunner)",
    );
  }
  const refuse = (reason) => {
    stderr.write(`${PREFIX} ${reason}\n`);
    return 2;
  };

  let loaded;
  try {
    loaded = registry ?? loadWorkerRegistry();
  } catch (error) {
    return refuse(messageOf(error));
  }
  const [problem] = validateWorkerRegistry(loaded);
  if (problem !== undefined) {
    return refuse(`infra/cloudflare/workers.json is invalid: ${problem}`);
  }

  const worker = env.CLOUDFLARE_WORKER_NAME;
  if (!worker) return refuse("CLOUDFLARE_WORKER_NAME is required");
  const entry = loaded.workers.find((candidate) => candidate.name === worker);
  if (!entry) {
    return refuse(
      `${sanitize(worker)} is not a registered Worker (infra/cloudflare/workers.json)`,
    );
  }
  const expectedSha = env.CLOUDFLARE_EXPECTED_SHA;
  if (!matches(SHA_PATTERN, expectedSha)) {
    return refuse("CLOUDFLARE_EXPECTED_SHA must be a 40-hex lowercase commit SHA");
  }
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  if (!matches(ACCOUNT_ID_PATTERN, accountId)) {
    return refuse(
      "CLOUDFLARE_ACCOUNT_ID must be the 32-hex GoGoCash account id (the same login reaches another account)",
    );
  }
  const pin = readWranglerPin();
  const installed =
    installedVersion === undefined ? installedWranglerVersion() : installedVersion;
  if (installed !== pin) {
    return refuse(
      `wrangler ${installed ?? "none"} is installed, but infra/cloudflare/package.json pins ${pin}; run npm ci`,
    );
  }

  try {
    const run = makeRunner({ accountId });
    const state = readDeploymentState({ worker, run });
    const identity = validateDeploymentIdentity(state, {
      worker,
      lane: entry.lane,
      expectedSha,
    });
    stdout.write(
      `${PREFIX} PASS ${identity.worker} (${identity.lane}) serves version ${identity.versionId} tagged ${identity.sha} at 100%\n`,
    );
    return 0;
  } catch (error) {
    stderr.write(`${PREFIX} FAIL ${messageOf(error)}\n`);
    return 1;
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    process.exitCode = main({
      env: process.env,
      stdout: process.stdout,
      stderr: process.stderr,
      makeRunner: createWranglerRunner,
    });
  } catch (error) {
    process.stderr.write(`${PREFIX} FAIL ${messageOf(error)}\n`);
    process.exitCode = 1;
  }
}
