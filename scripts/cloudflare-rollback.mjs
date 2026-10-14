#!/usr/bin/env node

/**
 * Roll a registered preview Worker back to a version on its known-good
 * allowlist (migration P1, preview only).
 *
 * The allowlist is the knownGood list in infra/cloudflare/workers.json. A live
 * run is Gate 2 and uses only merged state: HEAD must be on origin/main, and the
 * registry in use must equal origin/main's copy. The script deploys one version
 * at 100% and never forces. It then proves identity on that version. Dry runs
 * execute nothing.
 */

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

import {
  readDeploymentState,
  readDeploymentStatus,
  readVersion,
  validateDeploymentIdentity,
} from "./cloudflare-deployment-identity.mjs";
import {
  ACCOUNT_ID_PATTERN,
  REPO_ROOT,
  VERSION_ID_PATTERN,
  createWranglerRunner,
  installedWranglerVersion,
  loadWorkerRegistry,
  readWranglerPin,
  sanitize,
  validateWorkerRegistry,
} from "./cloudflare-workers.mjs";

const PREFIX = "[cloudflare-rollback]";
const USAGE =
  "usage: node scripts/cloudflare-rollback.mjs --worker <name> --version <version-id> [--dry-run]";
const ACCOUNT_REFUSAL =
  "CLOUDFLARE_ACCOUNT_ID must be the 32-hex GoGoCash account id (the same login reaches another account)";

const isString = (value) => typeof value === "string";
const matches = (pattern, value) => isString(value) && pattern.test(value);
const messageOf = (error) =>
  error instanceof Error ? error.message : "unknown failure";
const shellQuote = (arg) =>
  /^[A-Za-z0-9@%._\/:=-]+$/.test(arg)
    ? arg
    : `'${arg.replaceAll("'", "'\\''")}'`;

function gitRead(args) {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
}

// Throws on any unknown or malformed option, and unless --worker and --version
// are each given exactly once.
export function parseRollbackArgs(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        worker: { type: "string", multiple: true },
        version: { type: "string", multiple: true },
        "dry-run": { type: "boolean" },
      },
    }));
  } catch {
    throw new Error("unknown or malformed option");
  }
  if (values.worker?.length !== 1 || values.version?.length !== 1) {
    throw new Error("--worker and --version are each required exactly once");
  }
  return {
    worker: values.worker[0],
    versionId: values.version[0],
    dryRun: values["dry-run"] === true,
  };
}

// Returns the one allowlisted version to deploy, or throws the first refusal.
export function planRollback(registry, { worker, versionId }) {
  if (!matches(VERSION_ID_PATTERN, versionId)) {
    throw new Error("--version must be a Worker version id (a lowercase UUID)");
  }
  const entry = registry.workers.find((candidate) => candidate.name === worker);
  if (!entry) {
    throw new Error(
      `${sanitize(worker)} is not a registered Worker (infra/cloudflare/workers.json)`,
    );
  }
  const known = entry.knownGood.find(
    (candidate) => candidate.versionId === versionId,
  );
  if (!known) {
    throw new Error(
      `${versionId} is not in ${worker}'s known-good allowlist (infra/cloudflare/workers.json)`,
    );
  }
  return { worker: entry.name, lane: entry.lane, versionId, sha: known.sha };
}

// The wrangler arguments for the rollback. Traffic moves only through
// `versions deploy`, never force, never `wrangler deploy` or `rollback`.
export function rollbackArgv({ worker, versionId, sha }) {
  return [
    "versions",
    "deploy",
    `${versionId}@100%`,
    "--name",
    worker,
    "--message",
    `rollback to known-good ${sha}`,
    "--yes",
  ];
}

// True only when origin/main's registry equals the registry in use.
function matchesOriginMain(git, registry) {
  try {
    return isDeepStrictEqual(
      JSON.parse(
        git(["show", "refs/remotes/origin/main:infra/cloudflare/workers.json"]),
      ),
      registry,
    );
  } catch {
    return false;
  }
}

// Returns the exit code: 0 done, 1 FAIL, 2 refused before a change.
export function main({
  argv,
  env,
  stdout,
  stderr,
  makeRunner,
  git,
  registry,
  installedVersion,
  now = Date.now,
}) {
  if (typeof makeRunner !== "function" || typeof git !== "function") {
    throw new TypeError(
      "main needs makeRunner and git (the CLI passes createWranglerRunner and gitRead)",
    );
  }
  const say = (text) => stdout.write(`${PREFIX} ${text}\n`);
  const refuse = (reason) => {
    stderr.write(`${PREFIX} ${reason}\n`);
    return 2;
  };
  const fail = (reason) => {
    stderr.write(`${PREFIX} FAIL ${reason}\n`);
    return 1;
  };

  let options;
  try {
    options = parseRollbackArgs(argv);
  } catch (error) {
    stderr.write(`${PREFIX} ${messageOf(error)}\n${PREFIX} ${USAGE}\n`);
    return 2;
  }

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

  let plan;
  try {
    plan = planRollback(loaded, options);
  } catch (error) {
    return refuse(messageOf(error));
  }

  if (options.dryRun) {
    const shown = ["node_modules/.bin/wrangler", ...rollbackArgv(plan)]
      .map(shellQuote)
      .join(" ");
    say(`dry run, nothing executed: ${shown}`);
    say("to deploy, rerun this script without --dry-run; do not paste the command");
    return 0;
  }

  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  if (!matches(ACCOUNT_ID_PATTERN, accountId)) return refuse(ACCOUNT_REFUSAL);
  const pin = readWranglerPin();
  const installed =
    installedVersion === undefined ? installedWranglerVersion() : installedVersion;
  if (installed !== pin) {
    return refuse(
      `wrangler ${installed ?? "none"} is installed, but infra/cloudflare/package.json pins ${pin}; run npm ci`,
    );
  }
  try {
    git(["merge-base", "--is-ancestor", "HEAD", "refs/remotes/origin/main"]);
  } catch {
    return refuse(
      "HEAD is not on origin/main; run a live rollback from a checkout of origin/main",
    );
  }
  if (!matchesOriginMain(git, loaded)) {
    return refuse(
      "infra/cloudflare/workers.json must equal its copy on origin/main; a live rollback uses only the merged allowlist",
    );
  }

  // Pre-check: Cloudflare must report the planned version with the planned tag.
  let run;
  let version;
  try {
    run = makeRunner({ accountId });
    version = readVersion({ worker: plan.worker, versionId: plan.versionId, run });
  } catch (error) {
    return fail(`${messageOf(error)}; nothing was deployed`);
  }
  const tag = version?.annotations?.["workers/tag"];
  if (version?.id !== plan.versionId || tag !== plan.sha) {
    const reported = isString(tag) && tag !== "" ? sanitize(tag) : "nothing";
    return fail(
      `refusing to deploy: Cloudflare reports ${sanitize(version?.id)} tagged ${reported}, the allowlist says ${plan.sha}`,
    );
  }

  // Current state: the rollback reference, or nothing to do.
  let deployment;
  try {
    deployment = readDeploymentStatus({ worker: plan.worker, run });
  } catch (error) {
    return fail(`${messageOf(error)}; nothing was deployed`);
  }
  const served = deployment?.versions;
  if (isDeepStrictEqual(served, [{ version_id: plan.versionId, percentage: 100 }])) {
    say(
      `${plan.worker} already serves known-good ${plan.versionId} at 100%; nothing deployed`,
    );
    return 0;
  }
  if (Array.isArray(served) && served.length > 0) {
    const listed = served
      .map((entry) => `${sanitize(entry?.version_id)}@${sanitize(entry?.percentage)}%`)
      .join(", ");
    say(`before: ${plan.worker} serves ${listed}`);
  } else {
    say(`before: ${plan.worker} has no active deployment`);
  }

  // Deploy exactly the allowlisted version at 100%, then prove identity on it.
  const start = now();
  try {
    run(rollbackArgv(plan));
  } catch (error) {
    return fail(
      `${messageOf(error)}; check node_modules/.bin/wrangler deployments status --name ${plan.worker}`,
    );
  }
  try {
    const state = readDeploymentState({ worker: plan.worker, run });
    validateDeploymentIdentity(state, {
      worker: plan.worker,
      lane: plan.lane,
      expectedSha: plan.sha,
      expectedVersionId: plan.versionId,
    });
  } catch (error) {
    return fail(`deployed, but the identity check failed: ${messageOf(error)}`);
  }
  const seconds = ((now() - start) / 1000).toFixed(1);
  say(
    `PASS ${plan.worker} serves known-good ${plan.versionId} (tag ${plan.sha}) at 100% after ${seconds}s`,
  );
  return 0;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    process.exitCode = main({
      argv: process.argv.slice(2),
      env: process.env,
      stdout: process.stdout,
      stderr: process.stderr,
      makeRunner: createWranglerRunner,
      git: gitRead,
    });
  } catch (error) {
    process.stderr.write(`${PREFIX} FAIL ${messageOf(error)}\n`);
    process.exitCode = 1;
  }
}
