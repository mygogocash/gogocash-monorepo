import assert from "node:assert/strict";
import test from "node:test";

import { validateDeploymentIdentity } from "./railway-deployment-identity.mjs";

const commitSha = "b".repeat(40);
const exactImage =
  "ghcr.io/mygogocash/gogocash-app-web@sha256:" + "a".repeat(64);

test("GitHub deployment requires the exact source commit", () => {
  assert.deepEqual(
    validateDeploymentIdentity(
      {
        deploymentId: "deployment-github",
        status: "SUCCESS",
        commitSha,
        configuredImage: null,
        deployedImage: null,
      },
      { kind: "github", expected: commitSha },
    ),
    {
      deploymentId: "deployment-github",
      status: "SUCCESS",
      kind: "github",
    },
  );
});

test("image deployment accepts a null commit when the exact digest matches", () => {
  assert.deepEqual(
    validateDeploymentIdentity(
      {
        deploymentId: "deployment-image",
        status: "SUCCESS",
        commitSha: null,
        configuredImage: exactImage,
        deployedImage: exactImage,
      },
      { kind: "image", expected: exactImage },
    ),
    {
      deploymentId: "deployment-image",
      status: "SUCCESS",
      kind: "image",
    },
  );
});

test("image deployment rejects another digest from the same package", () => {
  assert.throws(
    () =>
      validateDeploymentIdentity(
        {
          deploymentId: "deployment-image",
          status: "SUCCESS",
          commitSha: null,
          configuredImage:
            "ghcr.io/mygogocash/gogocash-app-web@sha256:" + "c".repeat(64),
          deployedImage:
            "ghcr.io/mygogocash/gogocash-app-web@sha256:" + "c".repeat(64),
        },
        { kind: "image", expected: exactImage },
      ),
    /configured image does not match/,
  );
});

test("image deployment rejects configured digest before it is deployed", () => {
  assert.throws(
    () =>
      validateDeploymentIdentity(
        {
          deploymentId: "old-successful-deployment",
          status: "SUCCESS",
          commitSha,
          configuredImage: exactImage,
          deployedImage: null,
        },
        { kind: "image", expected: exactImage },
      ),
    /deployed image does not match/,
  );
});

test("all delivery modes fail closed on a non-successful deployment", () => {
  assert.throws(
    () =>
      validateDeploymentIdentity(
        {
          deploymentId: "deployment-image",
          status: "FAILED",
          commitSha: null,
          configuredImage: exactImage,
          deployedImage: exactImage,
        },
        { kind: "image", expected: exactImage },
      ),
    /has not converged/,
  );
});

/**
 * Railway scales an idle preview service to zero and reports the *already
 * successful* deployment as SLEEPING. Treating that as a failure made
 * `Pre-deploy verify` drain all 60 attempts and fail closed on a healthy
 * environment (gogocash-admin-preview, 2026-09-06, merge d6c22a94): the
 * deploy had landed at 14:18:49Z and /offer/deployment-proof already echoed
 * the expected SHA. SLEEPING is a post-success state, so it converges — but
 * only once the identity checks below have passed like any other deployment.
 */
test("a sleeping deployment converges when the commit identity matches", () => {
  assert.deepEqual(
    validateDeploymentIdentity(
      {
        deploymentId: "deployment-asleep",
        status: "SLEEPING",
        commitSha,
        configuredImage: null,
        deployedImage: null,
      },
      { kind: "github", expected: commitSha },
    ),
    {
      deploymentId: "deployment-asleep",
      status: "SLEEPING",
      kind: "github",
    },
  );
});

test("a sleeping image deployment converges on the authorized digest", () => {
  assert.deepEqual(
    validateDeploymentIdentity(
      {
        deploymentId: "deployment-asleep-image",
        status: "SLEEPING",
        commitSha: null,
        configuredImage: exactImage,
        deployedImage: exactImage,
      },
      { kind: "image", expected: exactImage },
    ),
    {
      deploymentId: "deployment-asleep-image",
      status: "SLEEPING",
      kind: "image",
    },
  );
});

test("sleeping does not exempt a deployment from the identity contract", () => {
  assert.throws(
    () =>
      validateDeploymentIdentity(
        {
          deploymentId: "deployment-asleep-wrong-sha",
          status: "SLEEPING",
          commitSha: "c".repeat(40),
          configuredImage: null,
          deployedImage: null,
        },
        { kind: "github", expected: commitSha },
      ),
    /commit does not match/,
  );
});

test("every non-converged status still fails closed", () => {
  for (const status of [
    "BUILDING",
    "DEPLOYING",
    "INITIALIZING",
    "QUEUED",
    "WAITING",
    "NEEDS_APPROVAL",
    "FAILED",
    "CRASHED",
    "REMOVED",
    "SKIPPED",
  ]) {
    assert.throws(
      () =>
        validateDeploymentIdentity(
          {
            deploymentId: "deployment-github",
            status,
            commitSha,
            configuredImage: null,
            deployedImage: null,
          },
          { kind: "github", expected: commitSha },
        ),
      /has not converged/,
      `expected ${status} to fail closed`,
    );
  }
});
