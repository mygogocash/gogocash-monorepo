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
  describeNonRailwayOrigin,
  LANES,
  readLiveLanePayload,
  resolveExpectedImages,
  validateLanePayload,
} from "./railway-lane-check.mjs";
import { validateDeploymentIdentity } from "./railway-deployment-identity.mjs";

const PREVIEW = LANES.preview;
export const APP_SERVICE_NAME = "gogocash-app-preview";
// Direct Railway service domain for gogocash-app-preview. Custom domain
// https://preview.gogocash.co routes through Cloudflare Worker
// gogocash-customer-web-preview, so Railway repin checks must hit the direct
// Railway origin to verify the repinned container instead of the Worker.
export const DEFAULT_RAILWAY_APP_WEB_URL =
  "https://gogocash-app-preview-preview.up.railway.app";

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
 * `served` ({url, headers}) lets a mismatch say when Railway never answered.
 */
export function assertRuntimeReleaseMarker(manifest, expectedSha, served) {
  const commit = manifest?.commit;
  if (typeof commit !== "string" || commit.length < 12) {
    throw new Error("env-manifest.json has no usable commit marker");
  }
  if (!expectedSha.startsWith(commit)) {
    const origin = describeNonRailwayOrigin(served?.url, served?.headers);
    throw new Error(
      `served bundle identifies commit ${commit}, expected ${expectedSha.slice(0, 12)}` +
        (origin ? ` — ${origin}` : ""),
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

/**
 * Returns the manifest plus what served it — the response headers are the
 * only evidence of whether the request reached Railway at all.
 */
export async function fetchRuntimeManifest(appWebUrl, fetchImpl = fetch) {
  const url = `${appWebUrl}/env-manifest.json`;
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`env-manifest.json returned HTTP ${response.status}`);
  }
  return {
    manifest: await response.json(),
    served: { url, headers: response.headers },
  };
}

async function main(environment = process.env) {
  const imageRef = resolveAuthorizedImage(environment);
  const expectedSha = resolveExpectedSha(environment);
  const appWebUrl = environment.APP_WEB_URL ?? DEFAULT_RAILWAY_APP_WEB_URL;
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

  // 7. Runtime release marker: retry briefly — the edge can lag the deploy.
  let lastError;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const { manifest, served } = await fetchRuntimeManifest(appWebUrl);
      assertRuntimeReleaseMarker(manifest, expectedSha, served);
      lastError = undefined;
      break;
    } catch (error) {
      lastError = error;
      await sleep(pollMs);
    }
  }
  if (lastError) throw lastError;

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
