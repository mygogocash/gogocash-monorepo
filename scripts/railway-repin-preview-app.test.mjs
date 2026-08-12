import assert from "node:assert/strict";
import test from "node:test";

import {
  APP_SERVICE_NAME,
  REPIN_MUTATION,
  assertPinnedSource,
  assertRuntimeReleaseMarker,
  classifyDeploymentProgress,
  deploymentIdentityFrom,
  findAppInstance,
  resolveAuthorizedImage,
  resolveExpectedSha,
} from "./railway-repin-preview-app.mjs";
import { validateDeploymentIdentity } from "./railway-deployment-identity.mjs";

const authorizedImage =
  "ghcr.io/mygogocash/gogocash-app-web@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const staleImage =
  "ghcr.io/mygogocash/gogocash-app-web@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const releaseSha = "6fce6af58812c1d044b604a9bf8289d88dfc2f09";

function instance({
  image = authorizedImage,
  repo = null,
  deploymentId = "dep-new",
  status = "SUCCESS",
  deployedImage = authorizedImage,
} = {}) {
  return {
    serviceId: "app-preview-id",
    source: { image, repo },
    latestDeployment: {
      id: deploymentId,
      status,
      meta: { image: deployedImage },
    },
  };
}

function lanePayload(appInstance) {
  return {
    data: {
      project: {
        services: {
          edges: [
            { node: { id: "app-preview-id", name: APP_SERVICE_NAME } },
            { node: { id: "api-preview-id", name: "gogocash-api-preview" } },
          ],
        },
      },
      environment: {
        serviceInstances: {
          edges: [
            { node: appInstance },
            {
              node: {
                serviceId: "api-preview-id",
                source: { image: null, repo: "mygogocash/gogocash-monorepo" },
                latestDeployment: { id: "dep-api", status: "SUCCESS", meta: {} },
              },
            },
          ],
        },
      },
    },
  };
}

test("mutation targets serviceInstanceUpdate with an environment-scoped input", () => {
  // The service-level CLI path (`railway service source connect`) echoed the
  // pin without persisting it on 2026-08-12; the environment-scoped mutation
  // is the only known-good write path.
  assert.match(REPIN_MUTATION, /serviceInstanceUpdate/);
  assert.match(REPIN_MUTATION, /\$environmentId: String/);
});

test("resolveAuthorizedImage rejects a floating tag", () => {
  assert.throws(
    () =>
      resolveAuthorizedImage({
        RAILWAY_EXPECTED_PREVIEW_APP_IMAGE:
          "ghcr.io/mygogocash/gogocash-app-web:preview",
      }),
    /authorized exact GHCR digest/,
  );
});

test("resolveAuthorizedImage accepts the exact digest reference", () => {
  assert.equal(
    resolveAuthorizedImage({
      RAILWAY_EXPECTED_PREVIEW_APP_IMAGE: authorizedImage,
    }),
    authorizedImage,
  );
});

test("resolveExpectedSha requires the full 40-hex SHA", () => {
  assert.throws(
    () => resolveExpectedSha({ RELEASE_COMMIT_SHA: "6fce6af5" }),
    /40-hex/,
  );
  assert.equal(
    resolveExpectedSha({ RELEASE_COMMIT_SHA: releaseSha }),
    releaseSha,
  );
});

test("findAppInstance resolves the app instance by service name", () => {
  const found = findAppInstance(lanePayload(instance()));
  assert.equal(found.serviceId, "app-preview-id");
});

test("findAppInstance fails when the app service is absent", () => {
  const payload = lanePayload(instance());
  payload.data.project.services.edges =
    payload.data.project.services.edges.slice(1);
  assert.throws(() => findAppInstance(payload), /missing service/);
});

test("assertPinnedSource catches a silently dropped pin", () => {
  // The exact 2026-08-12 failure: CLI reported the new image, instance kept
  // the old one. Read-back comparison is the only thing that catches it.
  assert.throws(
    () => assertPinnedSource(instance({ image: staleImage }), authorizedImage),
    /pin did not persist/,
  );
});

test("assertPinnedSource rejects a retained repository source", () => {
  assert.throws(
    () =>
      assertPinnedSource(
        instance({ repo: "mygogocash/gogocash-monorepo" }),
        authorizedImage,
      ),
    /repository source/,
  );
});

test("assertPinnedSource accepts a verified pin", () => {
  assertPinnedSource(instance(), authorizedImage);
});

test("progress: the pre-repin deployment is history, not evidence", () => {
  const result = classifyDeploymentProgress(
    instance({ deploymentId: "dep-old", deployedImage: staleImage }),
    authorizedImage,
    "dep-old",
  );
  assert.equal(result.state, "waiting");
});

test("progress: a NEW deployment on the stale digest is a hard failure", () => {
  // SUCCESS on the wrong image was reported as green by every tool involved
  // on 2026-08-12. It must be a failure here, not a wait.
  const result = classifyDeploymentProgress(
    instance({ deploymentId: "dep-new", deployedImage: staleImage }),
    authorizedImage,
    "dep-old",
  );
  assert.equal(result.state, "failed");
  assert.match(result.reason, /pin did not drive the redeploy/);
});

test("progress: authorized digest still building keeps waiting", () => {
  const result = classifyDeploymentProgress(
    instance({ status: "BUILDING" }),
    authorizedImage,
    "dep-old",
  );
  assert.equal(result.state, "waiting");
});

test("progress: authorized digest at SUCCESS is done", () => {
  const result = classifyDeploymentProgress(
    instance(),
    authorizedImage,
    "dep-old",
  );
  assert.equal(result.state, "done");
});

test("progress: authorized digest that CRASHED is a failure", () => {
  const result = classifyDeploymentProgress(
    instance({ status: "CRASHED" }),
    authorizedImage,
    "dep-old",
  );
  assert.equal(result.state, "failed");
});

test("deployment identity shaped for validateDeploymentIdentity passes", () => {
  const identity = deploymentIdentityFrom(instance());
  const verdict = validateDeploymentIdentity(identity, {
    kind: "image",
    expected: authorizedImage,
  });
  assert.equal(verdict.status, "SUCCESS");
});

test("deployment identity fails when the deployed image is stale", () => {
  const identity = deploymentIdentityFrom(
    instance({ deployedImage: staleImage }),
  );
  assert.throws(
    () =>
      validateDeploymentIdentity(identity, {
        kind: "image",
        expected: authorizedImage,
      }),
    /deployed image does not match/,
  );
});

test("runtime marker accepts the served commit prefix", () => {
  assertRuntimeReleaseMarker({ commit: releaseSha.slice(0, 12) }, releaseSha);
});

test("runtime marker rejects a different release", () => {
  assert.throws(
    () => assertRuntimeReleaseMarker({ commit: "0ee36157989b" }, releaseSha),
    /served bundle identifies commit/,
  );
});

test("runtime marker rejects a missing commit field", () => {
  assert.throws(
    () =>
      assertRuntimeReleaseMarker(
        { schema: "gogocash.env-manifest/1" },
        releaseSha,
      ),
    /no usable commit marker/,
  );
});
