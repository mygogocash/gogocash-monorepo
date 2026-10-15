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

export const WORKER = "gogocash-admin-api-preview";
export const SECRET = "JWT_ADMIN_SECRET";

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

/** Wrangler's env: the parent's minus every WRANGLER_* and RAILWAY_* key, with the logging fixed. */
export function wranglerEnv(parent, accountId) {
  const env = {};
  for (const [key, value] of Object.entries(parent)) {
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

/** Railway's env: the parent's minus RAILWAY_*, WRANGLER_* and CLOUDFLARE_*. A token is added only for the keychain path. */
export function railwayEnv(parent, token) {
  const env = {};
  for (const [key, value] of Object.entries(parent)) {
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

function dryRun(io, contract) {
  const lines = [
    "w1-s5: rotate dry run: nothing runs. --apply is the founder's Gate 2 step, and agents never run it.",
    `w1-s5: secret: ${SECRET} (rotated: ${contract.rotated.join(", ")}; generation vars left alone: ${contract.generationVars.join(", ")})`,
    `w1-s5: target 1: Worker ${WORKER} (uploaded tagged, then deployed by the founder)`,
    `w1-s5: target 2: Nest preview service ${RAILWAY_PREVIEW.serviceName} (project ${RAILWAY_PREVIEW.projectName}, environment ${RAILWAY_PREVIEW.environmentName})`,
    "w1-s5: order: 1 Worker upload, 2 founder Worker deploy, 3 identity check, 4 Nest variable staged, 5 Nest redeploy",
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
      throw error;
    }
  }
  const railway = (args, extra = {}) => {
    assertNoDenyId(args);
    return runners.exec("railway", args, { env: railwayEnv(env, token), ...extra });
  };

  const status = railway(["status", "--project", RAILWAY_PREVIEW.project, "--environment", RAILWAY_PREVIEW.environment, "--json"]);
  if (status.timedOut || status.status !== 0) {
    throw new RotateError(4, `railway status failed (exit ${status.timedOut ? "timeout" : status.status}); run railway status yourself to see why`);
  }
  const project = parseJson(status.stdout, 4, "railway status printed no JSON; nothing ran");
  const rule = railwayIdentityRule(project, { keychain: railwayAuth === "keychain" });
  if (rule !== null) throw new RotateError(2, `Railway identity refused: ${rule}`);

  const wrangler = runners.wrangler;
  const versions = parseJson(wrangler(["versions", "list", "--name", WORKER, "--json"]), 4, "versions list printed no JSON");
  if (!Array.isArray(versions) || versions.length === 0) {
    throw new RotateError(4, "no uploaded version: make a tagged upload first (preview-runbook §2)");
  }
  const base = versions[versions.length - 1];
  const tag = base?.annotations?.["workers/tag"];
  if (typeof base?.id !== "string" || !VERSION_ID_PATTERN.test(base.id) || typeof tag !== "string" || !SHA_PATTERN.test(tag)) {
    throw new RotateError(4, "the latest version has no commit tag: make a tagged upload first");
  }
  io.out(`w1-s5: base_version: ${base.id} tag=${tag}`);

  const deployed = parseJson(wrangler(["deployments", "status", "--name", WORKER, "--json"]), 4, "deployments status printed no JSON");
  const live = Array.isArray(deployed?.versions) ? deployed.versions : [];
  io.out(
    live.length === 0
      ? "w1-s5: deployed: none"
      : `w1-s5: deployed: ${live.map((entry) => `${entry.version_id}@${entry.percentage}%`).join(", ")}`,
  );

  io.out(`w1-s5: plan: rotate ${SECRET} on Nest preview (${RAILWAY_PREVIEW.serviceName}) and on the Worker ${WORKER}`);
  const answer = await io.readLine(`type ${WORKER} to rotate ${SECRET} on Nest preview and the Worker: `, 300000);
  if (answer !== WORKER) throw new RotateError(2, "not confirmed; nothing changed");

  return writeRotation({ io, env, runners, railway, wrangler, base, tag, accountId });
}

async function writeRotation({ io, env, runners, railway, wrangler, tag, accountId }) {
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
  io.out(`w1-s5: worker_version: ${versionId} (uploaded, not deployed; tag ${tag})`);

  io.out(`w1-s5: deploy ${versionId} per preview-runbook §2 (Gate 2: ledger the telemetry settings before and after; the --config choice is made there), then type deployed (or abort)`);
  const confirmed = await io.readLine("deployed or abort: ", 1800000);
  if (confirmed !== "deployed") {
    throw new RotateError(1, `worker version ${versionId} uploaded; Nest unchanged; if you deployed it, re-run rotate now`);
  }

  let identity = null;
  for (let attempt = 1; attempt <= 3 && identity === null; attempt += 1) {
    try {
      const state = readDeploymentState({ worker: WORKER, run: wrangler });
      identity = validateDeploymentIdentity(state, { worker: WORKER, lane: "preview", expectedSha: tag, expectedVersionId: versionId });
    } catch (error) {
      io.err(`w1-s5: identity: ${error.message}`);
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
  const live = railway(["redeploy", "--project", RAILWAY_PREVIEW.project, "--environment", RAILWAY_PREVIEW.environment, "--service", RAILWAY_PREVIEW.service, "--yes"]);
  if (live.timedOut || live.status !== 0) {
    throw new RotateError(1, "the new value is staged on Nest, not live; any Nest deploy applies it; redeploy gogocash-api-preview now or re-run rotate");
  }

  io.out(`w1-s5: rotated: ${SECRET} (Nest preview, ${WORKER} ${versionId})`);
  io.out(`w1-s5: next: remove ${SECRET} from the preview values file you pass to scripts/railway-apply-secrets.sh (leave it empty; the script then skips it), or its next preview run restores the old secret on Nest`);
  io.out("w1-s5: next: smoke checklist in docs/migration/w1-s5-runbook.md (section 8)");
  io.out(`w1-s5: next: knownGood for ${WORKER} keeps no version older than this rotation (preview-runbook Identity)`);
  io.out("w1-s5: ledger: w1-admin-session-rotation (runbook section 9)");
  return 0;
}
