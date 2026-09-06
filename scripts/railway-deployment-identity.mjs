#!/usr/bin/env node

/**
 * Validate the latest Railway deployment against its delivery contract.
 *
 * GitHub-sourced services bind to a 40-character commit SHA. Immutable image
 * services bind to the exact authorized digest instead: Railway image
 * deployments may legitimately omit meta.commitHash.
 */

import { pathToFileURL } from "node:url";

import { APP_WEB_IMAGE_REF_PATTERN } from "./railway-lane-check.mjs";

/**
 * Deployment states that mean "this deployment is live as authorized".
 *
 * SUCCESS is the freshly converged state. SLEEPING is the same deployment
 * after Railway scaled an idle service to zero — it is assigned only to a
 * deployment that already succeeded, so it is a post-success state, never a
 * pre-success one. Omitting it made `Pre-deploy verify` fail closed against a
 * healthy environment whenever a preview service idled out before the job ran.
 *
 * Everything else — BUILDING, DEPLOYING, QUEUED, FAILED, CRASHED, REMOVED and
 * friends — stays outside this set so the wait keeps failing closed. Membership
 * here only concedes that a converged service may be idle; it grants no
 * exemption from the commit-SHA and image-digest checks below.
 */
export const CONVERGED_DEPLOYMENT_STATUSES = new Set(["SUCCESS", "SLEEPING"]);

function requireText(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`missing ${label}`);
  }
  return value;
}

export function validateDeploymentIdentity(deployment, { kind, expected }) {
  if (!deployment || typeof deployment !== "object") {
    throw new Error("missing deployment");
  }

  const deploymentId = requireText(deployment.deploymentId, "deployment id");
  if (!CONVERGED_DEPLOYMENT_STATUSES.has(deployment.status)) {
    throw new Error(
      `deployment has not converged (status ${deployment.status})`,
    );
  }

  if (kind === "github") {
    if (!/^[0-9a-f]{40}$/.test(expected ?? "")) {
      throw new Error("invalid expected commit SHA");
    }
    if (deployment.commitSha !== expected) {
      throw new Error("deployment commit does not match the expected SHA");
    }
  } else if (kind === "image") {
    if (!APP_WEB_IMAGE_REF_PATTERN.test(expected ?? "")) {
      throw new Error("invalid expected app-web image digest");
    }
    if (deployment.configuredImage !== expected) {
      throw new Error(
        "configured image does not match the authorized exact digest",
      );
    }
    if (deployment.deployedImage !== expected) {
      throw new Error(
        "deployed image does not match the authorized exact digest",
      );
    }
  } else {
    throw new Error(`unsupported deployment identity kind: ${kind}`);
  }

  return {
    deploymentId,
    status: deployment.status,
    kind,
  };
}

function main(environment = process.env) {
  const raw = requireText(
    environment.RAILWAY_DEPLOYMENT_JSON,
    "RAILWAY_DEPLOYMENT_JSON",
  );
  let deployment;
  try {
    deployment = JSON.parse(raw);
  } catch {
    throw new Error("RAILWAY_DEPLOYMENT_JSON is malformed");
  }

  validateDeploymentIdentity(deployment, {
    kind: environment.RAILWAY_DEPLOYMENT_KIND,
    expected: environment.RAILWAY_EXPECTED_DEPLOYMENT_IDENTITY,
  });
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
    process.stderr.write(`[railway-deployment] ${message}\n`);
    process.exitCode = 1;
  }
}
