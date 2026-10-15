// The W1 S5 session-secret rotation (design 2.7, gap 9): JWT_ADMIN_SECRET on
// Nest preview and on the admin-api Worker, Worker first, so every intermediate
// state fails closed. The value lives only in this process's memory and in the
// stdin of the two children that take it. It never reaches argv, an env var, a
// file or any output. Child stdout and stderr are never printed.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  ACCOUNT_ID_PATTERN,
  SHA_PATTERN,
  VERSION_ID_PATTERN,
  installedWranglerVersion,
  readWranglerPin,
  REPO_ROOT,
} from "../../../scripts/cloudflare-workers.mjs";
import { readDeploymentState, validateDeploymentIdentity } from "../../../scripts/cloudflare-deployment-identity.mjs";
import { withoutNodeControl } from "./env.mjs";

const WORKER = "gogocash-admin-api-preview";
const SECRET = "JWT_ADMIN_SECRET";

/** The preview Nest service, by the ids the S5 kit pins (railway-apply-secrets.sh). */
export const RAILWAY_PREVIEW = Object.freeze({
  project: "9b10473a-2831-4115-a69d-091e41f0511f",
  projectName: "GoGoCash",
  environment: "477ad843-3947-4392-9ff7-817c5d2d8d52",
  environmentName: "preview",
  service: "3d541b8e-ad90-4fee-be19-75634338bdfd",
  serviceName: "gogocash-api-preview",
});

/** Production ids. No argv the kit builds may carry one. */
export const RAILWAY_DENY = Object.freeze({
  environment: "b24540c5-dc62-4585-9285-86485e86a399",
  service: "912b6753-2f4c-46c5-bdd8-4eebfa0d3271",
});

export const KEYCHAIN_RAILWAY = Object.freeze({
  service: "GoGoCash Railway preview token (agent)",
  account: "railway-preview",
});

/** A refused rotation. `exitCode` is 2 (refusal), 4 (precondition) or 1 (a failed step). */
export class RotateError extends Error {
  constructor(exitCode, message) {
    super(message);
    this.name = "RotateError";
    this.exitCode = exitCode;
  }
}

// Nest's new deployment is polled 40 times, 15 seconds apart (ten minutes). The states are the ones
// railway-deployment-identity.mjs uses: SUCCESS and SLEEPING are live, and the three below never go live.
const NEST_POLLS = 40;
const NEST_POLL_MS = 15000;
const NEST_LIVE = new Set(["SUCCESS", "SLEEPING"]);
const NEST_DEAD = new Set(["FAILED", "CRASHED", "REMOVED"]);

/** A railway child that could not start. It takes the branch of a child that exited non-zero. */
const NOT_RUN = Object.freeze({ status: null, signal: null, timedOut: false, stdout: "", stderr: "" });

const exitOf = (error) => (Number.isInteger(error?.status) ? String(error.status) : "unknown");
const childExit = (child) => (child.timedOut ? "timeout" : (child.status ?? "unknown"));

/**
 * A wrangler read that must succeed. Its message names the subcommand and the exit status only:
 * the runner's stderr is never printed (design 2.8).
 */
function mustRead(run, args) {
  try {
    return run(args);
  } catch (error) {
    throw new RotateError(4, `wrangler ${args[0]} ${args[1]} failed (exit ${exitOf(error)})`);
  }
}

/** The deployed line. It is information only: a failed read prints unknown and the run goes on. */
function deployedLine(wrangler) {
  let deployed;
  try {
    deployed = JSON.parse(wrangler(["deployments", "status", "--name", WORKER, "--json"]));
  } catch (error) {
    if (/has no deployments/.test(String(error?.message ?? ""))) return "w1-s5: deployed: none";
    return "w1-s5: deployed: unknown (information only; wrangler deployments status did not succeed)";
  }
  const live = Array.isArray(deployed?.versions) ? deployed.versions : [];
  return live.length === 0
    ? "w1-s5: deployed: none"
    : `w1-s5: deployed: ${live.map((entry) => `${entry.version_id}@${entry.percentage}%`).join(", ")}`;
}

/**
 * One identity check of the Worker: its one version at 100% under the expected tag. Returns the identity,
 * or the message to print. A failed read prints its subcommand and status; a failed check prints its own
 * message, which never names a value.
 */
function checkWorkerIdentity(wrangler, { versionId, tag }) {
  let state;
  try {
    state = readDeploymentState({ worker: WORKER, run: (args) => mustRead(wrangler, args) });
  } catch (error) {
    return { identity: null, message: error instanceof RotateError ? error.message : "the deployment state could not be read" };
  }
  try {
    const identity = validateDeploymentIdentity(state, { worker: WORKER, lane: "preview", expectedSha: tag, expectedVersionId: versionId });
    return { identity, message: null };
  } catch (error) {
    return { identity: null, message: error.message };
  }
}

/** The preview API instance in the preview environment of a `railway status --json` payload, or null. */
function previewInstance(project) {
  const environment = (project?.environments?.edges ?? [])
    .map((edge) => edge?.node)
    .find((node) => node?.id === RAILWAY_PREVIEW.environment);
  return (environment?.serviceInstances?.edges ?? []).map((edge) => edge?.node).find((node) => node?.serviceId === RAILWAY_PREVIEW.service) ?? null;
}

/** Nest's latest deployment now, or null when the read fails or shows none. A failed read is a retry, not a verdict. */
function readNestDeployment(railway) {
  const child = railway(["status", "--project", RAILWAY_PREVIEW.project, "--environment", RAILWAY_PREVIEW.environment, "--json"]);
  if (child.timedOut || child.status !== 0) return null;
  let project;
  try {
    project = JSON.parse(child.stdout);
  } catch {
    return null;
  }
  const deployment = previewInstance(project)?.latestDeployment;
  if (deployment === null || typeof deployment !== "object" || typeof deployment.id !== "string") return null;
  return { id: deployment.id, status: typeof deployment.status === "string" ? deployment.status : "pending" };
}

/**
 * Waits until the exact deployment returned by redeploy --json is live. Other deployments, including
 * ones that became live during the founder's Worker deploy prompt, are not evidence. Resolves to null once the new
 * deployment is live, or to the reason it is not.
 */
async function awaitNestLive({ railway, deploymentId, io, pause }) {
  let shown = null;
  for (let poll = 1; poll <= NEST_POLLS; poll += 1) {
    const seen = readNestDeployment(railway);
    if (seen !== null && seen.id === deploymentId) {
      if (seen.status !== shown) {
        io.out(`w1-s5: nest deployment: ${seen.status}`);
        shown = seen.status;
      }
      if (NEST_LIVE.has(seen.status)) return null;
      if (NEST_DEAD.has(seen.status)) return `the new deployment ended ${seen.status}`;
    }
    if (poll < NEST_POLLS) await pause(NEST_POLL_MS);
  }
  return `the new deployment did not converge within ${NEST_POLLS} polls`;
}

/**
 * The secret contract: the env-parity secrets must be exactly the one name the
 * registry's admin-api entry lists. GENERATION_VARS are vars, printed in guidance
 * only, and never rotated here.
 */
export function checkSecretContract(parity, registryEntry) {
  const secrets = (parity.secrets ?? []).map((entry) => entry.name);
  const registrySecrets = registryEntry?.secrets ?? [];
  if (secrets.length !== 1 || secrets[0] !== SECRET || registrySecrets.length !== 1 || registrySecrets[0] !== SECRET) {
    throw new RotateError(2, "the secret contract changed; review rotate");
  }
  const generationVars = (parity.vars ?? [])
    .map((entry) => entry.name)
    .filter((name) => typeof name === "string" && name.endsWith("_SESSION_GENERATION"));
  return { rotated: [SECRET], generationVars };
}

export function loadContract() {
  const parity = JSON.parse(readFileSync(join(REPO_ROOT, "apps", "admin-api", "env-parity.json"), "utf8"));
  const registry = JSON.parse(readFileSync(join(REPO_ROOT, "infra", "cloudflare", "workers.json"), "utf8")).workers;
  return checkSecretContract(parity, registry.find((entry) => entry.name === WORKER));
}

/**
 * Wrangler's env: the parent's minus every WRANGLER_* and RAILWAY_* key and the Node control variables, with the
 * logging fixed.
 */
export function wranglerEnv(parent, accountId) {
  const env = {};
  for (const [key, value] of Object.entries(withoutNodeControl(parent))) {
    if (!key.startsWith("WRANGLER_") && !key.startsWith("RAILWAY_")) env[key] = value;
  }
  return {
    ...env,
    CLOUDFLARE_ACCOUNT_ID: accountId,
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_LOG_SANITIZE: "true",
    WRANGLER_WRITE_LOGS: "false",
    WRANGLER_LOG: "log",
  };
}

/**
 * Railway's env: the parent's minus RAILWAY_*, WRANGLER_*, CLOUDFLARE_* and the Node control variables. A token is
 * added only for the keychain path.
 */
export function railwayEnv(parent, token) {
  const env = {};
  for (const [key, value] of Object.entries(withoutNodeControl(parent))) {
    if (!key.startsWith("RAILWAY_") && !key.startsWith("WRANGLER_") && !key.startsWith("CLOUDFLARE_")) env[key] = value;
  }
  if (token !== undefined) env.RAILWAY_TOKEN = token;
  return env;
}

/** A programming-error guard: no argv the kit builds may name a production id. */
export function assertNoDenyId(argv) {
  const denied = [RAILWAY_DENY.environment, RAILWAY_DENY.service];
  if (argv.some((token) => denied.includes(token))) {
    throw new RotateError(2, "a production id reached a Railway argv; refused");
  }
}

/** 48 random bytes, base64url: 64 characters, one value per run. */
export function newSecret(random) {
  return random(48).toString("base64url");
}

/**
 * The Railway identity rules of railway-apply-secrets.sh, for the API service
 * only. Returns the failing rule's name, or null. Never the JSON.
 */
export function railwayIdentityRule(project, { keychain }) {
  if (project?.id !== RAILWAY_PREVIEW.project || project?.name !== RAILWAY_PREVIEW.projectName) {
    return "project id or name";
  }
  if (!Array.isArray(project?.environments?.edges)) return "environment edges";
  const environmentNodes = project.environments.edges.map((edge) => edge?.node);
  const environments = environmentNodes.filter(
    (node) => node?.id === RAILWAY_PREVIEW.environment && node?.name === RAILWAY_PREVIEW.environmentName,
  );
  if (environments.length !== 1) return "environment id or name";
  const services = (project?.services?.edges ?? []).map((edge) => edge?.node);
  const api = services.filter((service) => service?.name === RAILWAY_PREVIEW.serviceName);
  if (api.length !== 1 || api[0].id !== RAILWAY_PREVIEW.service) return "service id";
  const instances = (environments[0]?.serviceInstances?.edges ?? [])
    .map((edge) => edge?.node)
    .filter((instance) => instance?.serviceId === RAILWAY_PREVIEW.service);
  if (instances.length !== 1) return "instance";
  if (keychain) {
    if (environmentNodes.length !== 1) return "keychain token reaches more than the preview environment";
    const deny = [
      ...environmentNodes.map((node) => node?.id),
      ...services.map((service) => service?.id),
      ...environmentNodes.flatMap((node) => (node?.serviceInstances?.edges ?? []).map((edge) => edge?.node?.serviceId)),
    ];
    if (deny.includes(RAILWAY_DENY.environment) || deny.includes(RAILWAY_DENY.service)) {
      return "keychain token reaches a production id";
    }
  }
  return null;
}

const VERSION_UUID = /Created version ([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}) with 1 secrets/;

function parseJson(text, exitCode, message) {
  try {
    return JSON.parse(text);
  } catch {
    throw new RotateError(exitCode, message);
  }
}

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** Stable object keys; array order remains significant (except the named bindings sorted below). */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
}

/**
 * An immutable version's code and configuration, excluding only the secret being rotated. Wrangler's
 * secret bulk command patches latest, so the new version must prove it still derives from the chosen
 * base before a founder is offered a deploy. Missing proof fails closed; none of these fields print.
 */
function versionResourceIdentity(version, { versionId, tag, requireSecret }) {
  if (version?.id !== versionId || version?.annotations?.["workers/tag"] !== tag) return null;
  const resources = version.resources;
  if (!isObject(resources) || !isObject(resources.script) || !isObject(resources.script_runtime)) return null;
  const etag = resources.script.etag;
  if (typeof etag !== "string" || etag.trim() === "") return null;
  if (typeof resources.script_runtime.compatibility_date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(resources.script_runtime.compatibility_date)) return null;
  if (!Array.isArray(resources.bindings)) return null;
  const names = new Set();
  const bindings = [];
  let secretPresent = false;
  for (const binding of resources.bindings) {
    if (!isObject(binding) || typeof binding.name !== "string" || binding.name === "" ||
        typeof binding.type !== "string" || binding.type === "" || names.has(binding.name)) return null;
    names.add(binding.name);
    // Secret values are absent from version detail. Matching descriptors cannot prove an undeclared
    // secret stayed unchanged, so the one-secret contract must hold on both base and new versions.
    if (binding.name !== SECRET && ["secret_text", "secret_key", "secrets_store_secret"].includes(binding.type)) return null;
    if (binding.name === SECRET) {
      if (binding.type !== "secret_text") return null;
      secretPresent = true;
    } else bindings.push(binding);
  }
  if (requireSecret && !secretPresent) return null;
  bindings.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return JSON.stringify(canonical({ etag, runtime: resources.script_runtime, bindings }));
}

/** Reads one exact version; caller-supplied text identifies only the phase, never provider output. */
function readResourceIdentity(wrangler, { versionId, tag, requireSecret, exitCode, failure }) {
  try {
    const version = JSON.parse(mustRead(wrangler, ["versions", "view", versionId, "--name", WORKER, "--json"]));
    const identity = versionResourceIdentity(version, { versionId, tag, requireSecret });
    if (identity !== null) return identity;
  } catch {
    // No provider error text or version/config content reaches the terminal.
  }
  throw new RotateError(exitCode, failure);
}

function dryRun(io, contract) {
  const lines = [
    "w1-s5: rotate dry run: nothing runs. --apply is the founder's Gate 2 step, and agents never run it.",
    `w1-s5: secret: ${SECRET} (rotated: ${contract.rotated.join(", ")}; generation vars left alone: ${contract.generationVars.join(", ")})`,
    `w1-s5: target 1: Worker ${WORKER} (uploaded tagged, then deployed by the founder)`,
    `w1-s5: target 2: Nest preview service ${RAILWAY_PREVIEW.serviceName} (project ${RAILWAY_PREVIEW.projectName}, environment ${RAILWAY_PREVIEW.environmentName})`,
    "w1-s5: order: 1 Worker upload, 2 founder Worker deploy, 3 identity check, 4 Nest variable staged, 5 Nest redeploy, 6 wait until Nest's new deployment is SUCCESS",
    "w1-s5: auth A: --railway-auth login (a fresh railway login, then railway logout after)",
    "w1-s5: auth B: --railway-auth keychain (the W-3 preview token, given to the railway child only)",
    "w1-s5: hazards: any token of either side is refused by the other once it rotates; a Worker rollback across this rotation restores the old secret; a Railway rollback is unverified, so never roll Nest back across it",
  ];
  for (const line of lines) io.out(line);
  return 0;
}

/**
 * The rotation. `apply` runs the preconditions in order, then the writes. Each
 * refusal throws RotateError with its exit code. Returns 0 on success.
 */
export async function runRotate({ apply, railwayAuth, io, runners, contract }) {
  if (!apply) return dryRun(io, contract);
  const env = io.env ?? {};
  if (io.isTTY !== true) throw new RotateError(2, "rotate --apply is interactive (founder, Gate 2); agents never run it");
  if (env.RAILWAY_TOKEN !== undefined || env.RAILWAY_API_TOKEN !== undefined) {
    throw new RotateError(2, "an inherited Railway token is set; unset it, then pass --railway-auth login or keychain");
  }
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  if (typeof accountId !== "string" || !ACCOUNT_ID_PATTERN.test(accountId)) {
    throw new RotateError(2, "CLOUDFLARE_ACCOUNT_ID is missing or malformed");
  }
  const installed = (runners.installedWranglerVersion ?? installedWranglerVersion)();
  const pinned = (runners.readWranglerPin ?? readWranglerPin)();
  if (installed !== pinned) throw new RotateError(2, "the installed wrangler differs from the pin");

  let token;
  if (railwayAuth === "keychain") {
    try {
      token = String(runners.keychain(KEYCHAIN_RAILWAY)).replace(/\n$/, "");
    } catch (error) {
      if (error?.code === "KEYCHAIN_NOT_FOUND") {
        throw new RotateError(4, `Keychain item not found: ${KEYCHAIN_RAILWAY.service} / ${KEYCHAIN_RAILWAY.account}`);
      }
      if (error?.code === "KEYCHAIN_FAILED") {
        throw new RotateError(4, `Keychain read failed for ${KEYCHAIN_RAILWAY.service} / ${KEYCHAIN_RAILWAY.account}`);
      }
      throw error;
    }
  }
  const railway = (args, extra = {}) => {
    assertNoDenyId(args);
    return runners.exec("railway", args, { env: railwayEnv(env, token), ...extra });
  };
  // A child that cannot start is a failed child, so its failure takes the usual recovery branch.
  const railwayChild = (args, extra = {}) => {
    try {
      return railway(args, extra);
    } catch (error) {
      if (error instanceof RotateError) throw error;
      return NOT_RUN;
    }
  };

  const status = railwayChild(["status", "--project", RAILWAY_PREVIEW.project, "--environment", RAILWAY_PREVIEW.environment, "--json"]);
  if (status.timedOut || status.status !== 0) {
    throw new RotateError(4, `railway status failed (exit ${childExit(status)}); run railway status yourself to see why`);
  }
  const project = parseJson(status.stdout, 4, "railway status printed no JSON; nothing ran");
  const rule = railwayIdentityRule(project, { keychain: railwayAuth === "keychain" });
  if (rule !== null) throw new RotateError(2, `Railway identity refused: ${rule}`);
  // The deployment that is latest before the redeploy. The wait after it ignores this id.
  const baseline = previewInstance(project)?.latestDeployment?.id ?? null;

  const wrangler = runners.wrangler;
  const versions = parseJson(mustRead(wrangler, ["versions", "list", "--name", WORKER, "--json"]), 4, "versions list printed no JSON");
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new RotateError(4, "no uploaded version: make a tagged upload first (preview-runbook §2)");
  }
  const base = versions[versions.length - 1];
  const tag = base?.annotations?.["workers/tag"];
  if (typeof base?.id !== "string" || !VERSION_ID_PATTERN.test(base.id) || typeof tag !== "string" || !SHA_PATTERN.test(tag)) {
    throw new RotateError(4, "the latest version has no commit tag: make a tagged upload first");
  }
  io.out(`w1-s5: base_version: ${base.id} tag=${tag}`);
  const baseIdentity = readResourceIdentity(wrangler, {
    versionId: base.id, tag, requireSecret: false, exitCode: 4,
    failure: "the base version resource proof is missing or unreadable; nothing changed",
  });

  io.out(deployedLine(wrangler));

  io.out(`w1-s5: plan: rotate ${SECRET} on Nest preview (${RAILWAY_PREVIEW.serviceName}) and on the Worker ${WORKER}`);
  const answer = await io.readLine(`type ${WORKER} to rotate ${SECRET} on Nest preview and the Worker: `, 300000);
  if (answer !== WORKER) throw new RotateError(2, "not confirmed; nothing changed");

  return writeRotation({ io, env, runners, railway: railwayChild, wrangler, baseIdentity, tag, accountId, baseline });
}

async function writeRotation({ io, env, runners, railway, wrangler, baseIdentity, tag, accountId, baseline }) {
  const value = newSecret(io.random);
  const message = `w1-s5 rotate ${new Date(io.now()).toISOString().slice(0, 10)}`;
  let upload;
  try {
    upload = runners.exec(join(REPO_ROOT, "node_modules", ".bin", "wrangler"), [
      "versions", "secret", "bulk", "--name", WORKER, "--message", message, "--tag", tag,
    ], {
      input: JSON.stringify({ [SECRET]: value }),
      env: wranglerEnv(env, accountId),
    });
  } catch {
    throw new RotateError(1, "FAIL upload: nothing changed; re-run rotate");
  }
  const created = upload.status === 0 && !upload.timedOut ? VERSION_UUID.exec(upload.stdout) : null;
  if (created === null) {
    throw new RotateError(1, `FAIL upload (exit ${upload.timedOut ? "timeout" : upload.status} | no version created): nothing changed; re-run rotate`);
  }
  const versionId = created[1];
  const resourceFailure = `worker version ${versionId} uploaded, not deployed; its resources could not be proven to match the base; Nest unchanged; do not deploy it, investigate competing uploads and re-run rotate`;
  const newIdentity = readResourceIdentity(wrangler, {
    versionId, tag, requireSecret: true, exitCode: 1, failure: resourceFailure,
  });
  if (newIdentity !== baseIdentity) throw new RotateError(1, resourceFailure);
  io.out(`w1-s5: worker_version: ${versionId} (uploaded, not deployed; tag ${tag})`);

  io.out(`w1-s5: deploy ${versionId} per preview-runbook §2 (Gate 2: ledger the telemetry settings before and after; the --config choice is made there), then type deployed (or abort)`);
  const confirmed = await io.readLine("deployed or abort: ", 1800000);
  if (confirmed !== "deployed") {
    throw new RotateError(1, `worker version ${versionId} uploaded; Nest unchanged; if you deployed it, re-run rotate now`);
  }

  let identity = null;
  for (let attempt = 1; attempt <= 3 && identity === null; attempt += 1) {
    const check = checkWorkerIdentity(wrangler, { versionId, tag });
    identity = check.identity;
    if (identity === null) {
      io.err(`w1-s5: identity: ${check.message}`);
      if (attempt < 3) {
        const again = await io.readLine("deployed to re-check, or abort: ", 1800000);
        if (again !== "deployed") break;
      }
    }
  }
  if (identity === null) {
    throw new RotateError(1, `worker version ${versionId} uploaded; Nest unchanged; if you deployed it, re-run rotate now`);
  }

  const staged = railway(["variable", "set", "--project", RAILWAY_PREVIEW.project, "--environment", RAILWAY_PREVIEW.environment, "--service", RAILWAY_PREVIEW.service, "--stdin", "--skip-deploys", SECRET], { input: value });
  if (staged.timedOut || staged.status !== 0) {
    throw new RotateError(1, "the Worker serves the new secret and Nest the old one: Nest-issued admin tokens are refused on Worker-routed ops (fail closed); re-run rotate");
  }
  const live = railway(["redeploy", "--project", RAILWAY_PREVIEW.project, "--environment", RAILWAY_PREVIEW.environment, "--service", RAILWAY_PREVIEW.service, "--yes", "--json"]);
  if (live.timedOut || live.status !== 0) {
    throw new RotateError(1, "the new value is staged on Nest, not live; any Nest deploy applies it; redeploy gogocash-api-preview now or re-run rotate");
  }

  // A redeploy that exits 0 has only been accepted. Only its returned deployment id can prove convergence.
  const identityFailure = "Nest redeploy was accepted, but its deployment identity is unverified; the new value is staged, and Nest may still accept the old secret; inspect gogocash-api-preview and verify the exact redeploy, or re-run rotate";
  const deployment = parseJson(live.stdout, 1, identityFailure);
  if (!isObject(deployment) || typeof deployment.id !== "string" || !VERSION_ID_PATTERN.test(deployment.id) || deployment.id === baseline) {
    throw new RotateError(1, identityFailure);
  }
  const notLive = await awaitNestLive({ railway, deploymentId: deployment.id, io, pause: runners.sleep });
  if (notLive !== null) {
    throw new RotateError(1, `Nest secret revocation remains unverified; the old secret may still work (${notLive}); inspect gogocash-api-preview and verify the exact redeploy, or re-run rotate`);
  }

  io.out(`w1-s5: rotated: ${SECRET} (Nest preview, ${WORKER} ${versionId})`);
  io.out(`w1-s5: next: remove ${SECRET} from the preview values file you pass to scripts/railway-apply-secrets.sh (leave it empty; the script then skips it), or its next preview run restores the old secret on Nest`);
  io.out("w1-s5: next: smoke checklist in docs/migration/w1-s5-runbook.md (section 8)");
  io.out(`w1-s5: next: knownGood for ${WORKER} keeps no version older than this rotation (preview-runbook Identity)`);
  io.out("w1-s5: ledger: w1-admin-session-rotation (runbook section 9)");
  return 0;
}
