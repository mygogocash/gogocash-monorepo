#!/usr/bin/env node

/**
 * Repin gogocash-app-preview to the authorized exact GHCR digest, redeploy,
 * and prove the RUNNING deployment serves that digest.
 *
 * Evidence 2026-08-12 (why this script is shaped the way it is):
 *   - `railway service source connect --image …` echoed the requested image
 *     back and did NOT persist it on the preview service instance. Only the
 *     environment-scoped `serviceInstanceUpdate` mutation applies the pin,
 *     so that is the only write this script performs.
 *   - `railway redeploy` returns {"success":true} even when it deploys the
 *     OLD image, so the redeploy call proves nothing by itself.
 *   - A deployment can reach SUCCESS on the stale digest; terminal status is
 *     meaningless unless meta.image is compared to the authorized reference.
 *
 * Sequence: read (capture rollback + baseline) → mutate → read back → redeploy
 * → poll until a NEW deployment serves the authorized digest at SUCCESS →
 * full lane contract → runtime release marker. Fails closed at every step.
 *
 * Auth: the Railway CLI reads RAILWAY_TOKEN from the environment. In CI this
 * must be the preview-scoped write token (RAILWAY_PREVIEW_WRITE_TOKEN); this
 * script never reads, prints, or forwards the token itself.
 */

import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import {
  APP_WEB_IMAGE_REF_PATTERN,
  LANES,
  readLiveLanePayload,
  resolveExpectedImages,
  validateLanePayload,
} from "./railway-lane-check.mjs";
import { validateDeploymentIdentity } from "./railway-deployment-identity.mjs";

const PREVIEW = LANES.preview;
export const APP_SERVICE_NAME = "gogocash-app-preview";

/**
 * Where the runtime release marker is read (changed 2026-10-13).
 *
 * Since the 2026-10-10 Cloudflare cutover, preview.gogocash.co is served by the
 * Worker gogocash-app-web-preview, which is uploaded separately from this
 * repin. Reading the marker there failed every repin while the Worker lagged
 * Railway ("served bundle identifies commit 60e54903a143, expected
 * b36c33015396" on b36c33015), even though Railway itself served the right
 * bundle. This script proves what THIS service serves, so it reads the app
 * service's own Railway domain, which no Cloudflare route fronts. Pinned like
 * the project and environment ids; confirmed with Railway's domains query
 * (serviceDomains of gogocash-app-preview in the preview environment, target
 * port 8080).
 */
export const RAILWAY_APP_DOMAIN = "gogocash-app-preview-preview.up.railway.app";
const PUBLIC_APP_URL = "https://preview.gogocash.co";
const PUBLIC_WORKER_NAME = "gogocash-app-web-preview";

/**
 * The origin the release marker is read from: the pinned Railway domain, or an
 * APP_WEB_URL override that must itself be a bare https Railway service origin.
 */
export function resolveRuntimeUrl(environment = process.env) {
  const raw = environment.APP_WEB_URL ?? `https://${RAILWAY_APP_DOMAIN}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    url = null;
  }
  const bareRailwayOrigin =
    url !== null &&
    url.protocol === "https:" &&
    /^[a-z0-9-]+\.up\.railway\.app$/.test(url.hostname) &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    url.pathname === "/" &&
    url.search === "" &&
    url.hash === "" &&
    raw.replace(/\/$/, "") === url.origin;
  if (!bareRailwayOrigin) {
    throw new Error(
      "APP_WEB_URL must be a bare https Railway service domain (*.up.railway.app): the release marker must come from Railway itself, not a Cloudflare-fronted host",
    );
  }
  return url.origin;
}

/**
 * Informational only: whether the public host (the Cloudflare Worker) serves
 * the release Railway now serves. Returns null when it does, else a notice.
 */
export function publicLagNotice(publicManifest, expectedSha) {
  const commit = publicManifest?.commit;
  const expected = expectedSha.slice(0, 12);
  if (typeof commit !== "string" || commit.length < 12) {
    return `${PUBLIC_APP_URL}/env-manifest.json could not be read; Railway serves ${expected}. Check the ${PUBLIC_WORKER_NAME} Worker.`;
  }
  if (expectedSha.startsWith(commit)) return null;
  return `${PUBLIC_APP_URL} (Cloudflare Worker ${PUBLIC_WORKER_NAME}) serves ${commit}; Railway serves ${expected}. Upload the scanned bytes to the Worker (owner go).`;
}

// Same shape ServiceSourceInput exposes: {source: {image}} — repo is left
// untouched so an accidental repo+image dual source cannot be introduced here.
export const REPIN_MUTATION = `
  mutation RepinPreviewApp($serviceId: String!, $environmentId: String!, $input: ServiceInstanceUpdateInput!) {
    serviceInstanceUpdate(serviceId: $serviceId, environmentId: $environmentId, input: $input)
  }
`;

export function resolveAuthorizedImage(environment = process.env) {
  const image = environment.RAILWAY_EXPECTED_PREVIEW_APP_IMAGE;
  if (typeof image !== "string" || !APP_WEB_IMAGE_REF_PATTERN.test(image)) {
    throw new Error(
      "RAILWAY_EXPECTED_PREVIEW_APP_IMAGE must contain the authorized exact GHCR digest",
    );
  }
  return image;
}

export function resolveExpectedSha(environment = process.env) {
  const sha = environment.RELEASE_COMMIT_SHA;
  if (typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error("RELEASE_COMMIT_SHA must be the exact 40-hex release SHA");
  }
  return sha;
}

function edges(container, label) {
  const list = container?.edges;
  if (!Array.isArray(list)) {
    throw new Error(`Railway payload is missing ${label}`);
  }
  return list.map((edge) => edge?.node).filter(Boolean);
}

/**
 * Locate the preview app service instance in a LANE_QUERY payload.
 * Returns {serviceId, source, latestDeployment}.
 */
export function findAppInstance(payload) {
  const services = edges(payload?.data?.project?.services, "project.services");
  const app = services.find((node) => node.name === APP_SERVICE_NAME);
  if (!app?.id) {
    throw new Error(`Railway is missing service ${APP_SERVICE_NAME}`);
  }
  const instances = edges(
    payload?.data?.environment?.serviceInstances,
    "environment.serviceInstances",
  );
  const instance = instances.find((node) => node.serviceId === app.id);
  if (!instance) {
    throw new Error(
      `${APP_SERVICE_NAME} has no service instance in ${PREVIEW.environmentName}`,
    );
  }
  return instance;
}

/**
 * The read-back that catches the CLI's silent no-op: the configured source
 * must be repo-free and byte-identical to the authorized reference.
 */
export function assertPinnedSource(instance, imageRef) {
  const source = instance?.source;
  if (!source || typeof source !== "object") {
    throw new Error(`${APP_SERVICE_NAME}: service instance has no source`);
  }
  if (source.repo != null) {
    throw new Error(
      `${APP_SERVICE_NAME}: immutable image delivery must not retain a GitHub repository source`,
    );
  }
  if (source.image !== imageRef) {
    throw new Error(
      `${APP_SERVICE_NAME}: pin did not persist — configured image does not match the authorized exact digest`,
    );
  }
}

function digestOf(imageRef) {
  const at = typeof imageRef === "string" ? imageRef.indexOf("@") : -1;
  return at === -1 ? null : imageRef.slice(at + 1);
}

/**
 * Decide what the latest deployment means for the repin in progress.
 *
 * baselineDeploymentId is the deployment that was latest BEFORE our redeploy;
 * any deployment still carrying that id is pre-repin history, not evidence.
 * A NEW deployment on the stale digest is a hard failure (the pin did not
 * drive the redeploy), because that is exactly the silent failure observed
 * on 2026-08-12. Returns {state: "done"|"failed"|"waiting", reason}.
 */
export function classifyDeploymentProgress(
  instance,
  imageRef,
  baselineDeploymentId,
) {
  const deployment = instance?.latestDeployment;
  if (!deployment || typeof deployment !== "object") {
    return { state: "waiting", reason: "no deployment visible yet" };
  }
  if (deployment.id === baselineDeploymentId) {
    return { state: "waiting", reason: "redeploy not registered yet" };
  }

  const deployedDigest = digestOf(deployment.meta?.image);
  const wantDigest = digestOf(imageRef);
  const status = deployment.status;

  if (deployedDigest !== wantDigest) {
    return {
      state: "failed",
      reason: `new deployment carries digest ${deployedDigest ?? "unknown"} instead of the authorized digest — the pin did not drive the redeploy`,
    };
  }
  if (status === "SUCCESS") {
    return { state: "done", reason: "authorized digest deployed" };
  }
  if (status === "FAILED" || status === "CRASHED" || status === "REMOVED") {
    return {
      state: "failed",
      reason: `deployment of the authorized digest ended ${status}`,
    };
  }
  return { state: "waiting", reason: `deployment ${status ?? "PENDING"}` };
}

/** Shape the LANE_QUERY instance into validateDeploymentIdentity's contract. */
export function deploymentIdentityFrom(instance) {
  return {
    deploymentId: instance?.latestDeployment?.id,
    status: instance?.latestDeployment?.status,
    configuredImage: instance?.source?.image,
    deployedImage: instance?.latestDeployment?.meta?.image,
  };
}

/**
 * env-manifest.json carries a 12-hex commit prefix (schema
 * gogocash.env-manifest/1). The marker proves the SERVED bundle identifies
 * this release, not merely that a container with the right label started.
 */
export function assertRuntimeReleaseMarker(manifest, expectedSha) {
  const commit = manifest?.commit;
  if (typeof commit !== "string" || commit.length < 12) {
    throw new Error("env-manifest.json has no usable commit marker");
  }
  if (!expectedSha.startsWith(commit)) {
    throw new Error(
      `served bundle identifies commit ${commit}, expected ${expectedSha.slice(0, 12)}`,
    );
  }
}

function railwayJson(args) {
  const output = execFileSync("railway", args, {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    return JSON.parse(output);
  } catch {
    throw new Error("Railway returned malformed JSON");
  }
}

function applyPin(serviceId, imageRef) {
  const result = railwayJson([
    "api",
    REPIN_MUTATION,
    "--variables",
    JSON.stringify({
      serviceId,
      environmentId: PREVIEW.environmentId,
      input: { source: { image: imageRef } },
    }),
    "--compact",
  ]);
  if (result?.data?.serviceInstanceUpdate !== true) {
    throw new Error("serviceInstanceUpdate did not confirm the pin");
  }
}

function triggerRedeploy() {
  execFileSync(
    "railway",
    [
      "redeploy",
      "--from-source",
      "-y",
      "-s",
      APP_SERVICE_NAME,
      "-e",
      PREVIEW.environmentName,
      "-p",
      PREVIEW.projectId,
      "--json",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

async function fetchRuntimeManifest(appWebUrl) {
  const response = await fetch(`${appWebUrl}/env-manifest.json`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`env-manifest.json returned HTTP ${response.status}`);
  }
  return response.json();
}

async function main(environment = process.env) {
  const imageRef = resolveAuthorizedImage(environment);
  const expectedSha = resolveExpectedSha(environment);
  const appWebUrl = resolveRuntimeUrl(environment);
  const timeoutMs = Number(environment.REPIN_TIMEOUT_MS ?? 600_000);
  const pollMs = Number(environment.REPIN_POLL_MS ?? 15_000);

  // 1. Read: capture the rollback reference and the baseline deployment.
  const before = findAppInstance(readLiveLanePayload(PREVIEW));
  const rollbackRef = before.source?.image ?? "(none)";
  const baselineDeploymentId = before.latestDeployment?.id ?? null;
  process.stdout.write(`[repin] rollback reference: ${rollbackRef}\n`);

  if (before.source?.image === imageRef) {
    process.stdout.write("[repin] pin already at the authorized digest\n");
  } else {
    // 2. Mutate — the only write in this script.
    applyPin(before.serviceId, imageRef);
  }

  // 3. Read back. This is the step that catches a silently dropped pin.
  assertPinnedSource(findAppInstance(readLiveLanePayload(PREVIEW)), imageRef);
  process.stdout.write("[repin] pin verified by read-back\n");

  // 4. Redeploy from the (now verified) source.
  triggerRedeploy();

  // 5. Poll until a NEW deployment serves the authorized digest at SUCCESS.
  const deadline = Date.now() + timeoutMs;
  let instance;
  for (;;) {
    instance = findAppInstance(readLiveLanePayload(PREVIEW));
    const progress = classifyDeploymentProgress(
      instance,
      imageRef,
      baselineDeploymentId,
    );
    process.stdout.write(`[repin] ${progress.state}: ${progress.reason}\n`);
    if (progress.state === "done") break;
    if (progress.state === "failed") throw new Error(progress.reason);
    if (Date.now() >= deadline) {
      throw new Error(
        "timed out waiting for a successful deployment of the authorized digest",
      );
    }
    await sleep(pollMs);
  }

  // 6. Bind identity + full lane contract with the digest we just deployed.
  validateDeploymentIdentity(deploymentIdentityFrom(instance), {
    kind: "image",
    expected: imageRef,
  });
  validateLanePayload(readLiveLanePayload(PREVIEW), PREVIEW, {
    expectedImages: resolveExpectedImages(PREVIEW, {
      RAILWAY_EXPECTED_PREVIEW_APP_IMAGE: imageRef,
    }),
  });

  // 7. Runtime release marker, read from Railway's own domain: retry briefly,
  //    since a new deployment can take a moment to answer.
  let lastError;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      assertRuntimeReleaseMarker(
        await fetchRuntimeManifest(appWebUrl),
        expectedSha,
      );
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
      await sleep(pollMs);
    }
  }
  if (lastError) throw lastError;
  process.stdout.write(`[repin] runtime marker verified at ${appWebUrl}\n`);

  // 8. Informational: the public host is a separately uploaded Worker. A lag
  //    there is surfaced as a warning, never a repin failure.
  let publicManifest;
  try {
    publicManifest = await fetchRuntimeManifest(PUBLIC_APP_URL);
  } catch {
    publicManifest = undefined;
  }
  const notice = publicLagNotice(publicManifest, expectedSha);
  if (notice) process.stdout.write(`::warning::${notice}\n`);

  process.stdout.write(
    `[repin] ${APP_SERVICE_NAME} serves ${imageRef} for ${expectedSha} (rollback: ${rollbackRef})\n`,
  );
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  main().catch((error) => {
    const message =
      error instanceof Error ? error.message : "unknown repin failure";
    process.stderr.write(`[repin] FAILED: ${message}\n`);
    process.exitCode = 1;
  });
}
