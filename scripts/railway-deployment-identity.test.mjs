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
    /not successful/,
  );
});
