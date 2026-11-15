import assert from "node:assert/strict";
import test from "node:test";

import {
  LANE_QUERY,
  assertDisjointLaneServiceIds,
  expectedPreviewLane,
  expectedProductionLane,
  railwayServiceContracts,
  resolveExpectedImages,
  validateLanePayload,
} from "./railway-lane-check.mjs";

const productionServiceIds = {
  "@gogocash/mobile": "mobile-id",
  "gogocash-admin": "admin-id",
  "gogocash-api": "api-id",
  "mongo-backup": "backup-id",
  "gogocash-worker": "worker-id",
};

const previewServiceIds = {
  "gogocash-app-preview": "app-preview-id",
  "gogocash-admin-preview": "admin-preview-id",
  "gogocash-api-preview": "api-preview-id",
};

const previewAppImage =
  "ghcr.io/mygogocash/gogocash-app-web@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const previewValidation = {
  expectedImages: {
    "gogocash-app-preview": previewAppImage,
  },
};

function payloadFor(expected, serviceIds, { branch } = {}) {
  const watchBranch = branch ?? expected.environmentName;
  const imageServiceNames = new Set(Object.keys(expected.imageSources ?? {}));
  return {
    data: {
      project: {
        id: expected.projectId,
        name: expected.projectName,
        services: {
          // Project graph contains BOTH lanes' services — that is the real
          // shape after the split. Isolation is enforced by triggers + IDs.
          edges: [
            ...Object.entries(productionServiceIds),
            ...Object.entries(previewServiceIds),
          ].map(([name, id]) => ({ node: { id, name } })),
        },
      },
      environment: {
        id: expected.environmentId,
        name: expected.environmentName,
        deploymentTriggers: {
          edges: Object.entries(serviceIds)
            .filter(([name]) => !imageServiceNames.has(name))
            .map(([, serviceId]) => ({
              node: {
                serviceId,
                repository: expected.repository,
                branch: watchBranch,
              },
            })),
        },
        serviceInstances: {
          edges: Object.entries(serviceIds).map(([name, serviceId]) => ({
            node: {
              serviceId,
              source: imageServiceNames.has(name)
                ? { image: previewAppImage, repo: null }
                : { image: null, repo: expected.repository },
              // Image lanes pull private GHCR — registry creds must be on the
              // latest deployment manifest. Value-free fixture only.
              latestDeployment: imageServiceNames.has(name)
                ? {
                    status: "SUCCESS",
                    meta: {
                      image: previewAppImage,
                      serviceManifest: {
                        deploy: {
                          registryCredentials: {
                            username: "encrypted-username-sentinel",
                            password: "encrypted-password-sentinel",
                          },
                        },
                      },
                    },
                  }
                : null,
            },
          })),
        },
      },
    },
  };
}

function validProductionPayload() {
  return payloadFor(expectedProductionLane, productionServiceIds);
}

function validPreviewPayload() {
  return payloadFor(expectedPreviewLane, previewServiceIds);
}

function validatePreview(payload = validPreviewPayload()) {
  return validateLanePayload(payload, expectedPreviewLane, previewValidation);
}

test("lane query > selects trigger metadata without variables or config", () => {
  assert.match(LANE_QUERY, /deploymentTriggers/);
  assert.match(LANE_QUERY, /serviceInstances/);
  assert.match(LANE_QUERY, /latestDeployment/);
  // registryCredentials live inside the opaque meta JSON; JS asserts presence.
  assert.match(LANE_QUERY, /\bmeta\b/);
  assert.match(LANE_QUERY, /\bimage\b/);
  assert.match(LANE_QUERY, /\brepo\b/);
  assert.doesNotMatch(LANE_QUERY, /\bconfig\b/);
  assert.doesNotMatch(LANE_QUERY, /\bvariables\b/);
});

test("lane validation > preview app missing GHCR registry credentials fails closed", () => {
  const payload = validPreviewPayload();
  const app = payload.data.environment.serviceInstances.edges.find(
    (edge) => edge.node.serviceId === previewServiceIds["gogocash-app-preview"],
  );
  delete app.node.latestDeployment.meta.serviceManifest.deploy
    .registryCredentials;

  assert.throws(
    () => validatePreview(payload),
    /requires private registry credentials/,
  );
});

test("lane validation > preview app registry credential values never render", () => {
  const rows = validatePreview();
  const rendered = JSON.stringify(rows);

  assert.doesNotMatch(rendered, /encrypted-username-sentinel/);
  assert.doesNotMatch(rendered, /encrypted-password-sentinel/);
  assert.equal(
    rows.find((row) => row.service === "gogocash-app-preview")
      ?.registryCredentials,
    "present",
  );
});

test("lane contracts > preview services are dedicated and disjoint from production names", () => {
  assert.deepEqual(
    [...expectedPreviewLane.services],
    ["gogocash-app-preview", "gogocash-admin-preview", "gogocash-api-preview"],
  );
  for (const name of expectedPreviewLane.services) {
    assert.equal(
      expectedProductionLane.services.includes(name),
      false,
      `${name} must not also be a production service name`,
    );
    assert.match(name, /-preview$/, `${name} must use the -preview suffix`);
  }
  assert.equal(expectedPreviewLane.environmentName, "preview");
  assert.equal(
    expectedPreviewLane.environmentId,
    "477ad843-3947-4392-9ff7-817c5d2d8d52",
  );
});

test("lane validation > correct production map passes with safe rows", () => {
  const rows = validateLanePayload(validProductionPayload());

  assert.deepEqual(
    rows.map(({ service, branch, lane }) => ({ service, branch, lane })),
    [
      { service: "@gogocash/mobile", branch: "production", lane: "production" },
      { service: "gogocash-admin", branch: "production", lane: "production" },
      { service: "gogocash-api", branch: "production", lane: "production" },
      { service: "mongo-backup", branch: "production", lane: "production" },
      { service: "gogocash-worker", branch: "production", lane: "production" },
    ],
  );
});

test("lane contracts > the production worker has a lane entry and a service-map entry", () => {
  assert.ok(
    expectedProductionLane.services.includes("gogocash-worker"),
    "gogocash-worker must be in the production lane services",
  );
  assert.equal(
    railwayServiceContracts("production")["gogocash-worker"],
    "gogocash-worker",
  );
  // No preview worker exists (out of scope for #6355), like mongo-backup.
  assert.equal(
    expectedPreviewLane.services.includes("gogocash-worker"),
    false,
  );
  assert.equal(railwayServiceContracts("preview")["gogocash-worker"], undefined);
});

test("lane validation > a production worker with no GitHub trigger fails closed", () => {
  const payload = validProductionPayload();
  const triggers = payload.data.environment.deploymentTriggers.edges;
  const index = triggers.findIndex(
    (edge) => edge.node.serviceId === productionServiceIds["gogocash-worker"],
  );
  assert.notEqual(index, -1);
  triggers.splice(index, 1);

  assert.throws(() => validateLanePayload(payload), /gogocash-worker/);
});

test("lane validation > a production payload without the worker service fails closed", () => {
  const payload = validProductionPayload();
  payload.data.project.services.edges =
    payload.data.project.services.edges.filter(
      (edge) => edge.node.name !== "gogocash-worker",
    );

  assert.throws(
    () => validateLanePayload(payload),
    /missing service gogocash-worker/,
  );
});

test("lane validation > correct preview map passes with dedicated services", () => {
  const rows = validatePreview();

  assert.deepEqual(
    rows.map(({ service, branch, lane, delivery }) => ({
      service,
      branch,
      lane,
      delivery,
    })),
    [
      {
        service: "gogocash-app-preview",
        branch: undefined,
        lane: "preview",
        delivery: "image",
      },
      {
        service: "gogocash-admin-preview",
        branch: "preview",
        lane: "preview",
        delivery: "github",
      },
      {
        service: "gogocash-api-preview",
        branch: "preview",
        lane: "preview",
        delivery: "github",
      },
    ],
  );
});

test("lane validation > secret-shaped payload fields are never returned", () => {
  const payload = validProductionPayload();
  payload.data.environment.variables = {
    JWT_SECRET: "secret-sentinel-must-never-render",
  };

  const rendered = JSON.stringify(validateLanePayload(payload));

  assert.doesNotMatch(rendered, /secret-sentinel/);
  assert.doesNotMatch(rendered, /JWT_SECRET/);
});

test("lane uniqueness > disjoint service IDs pass", () => {
  const productionRows = validateLanePayload(validProductionPayload());
  const previewRows = validatePreview();

  assert.doesNotThrow(() =>
    assertDisjointLaneServiceIds(productionRows, previewRows),
  );
});

test("lane uniqueness > shared service ID fails closed", () => {
  const productionRows = validateLanePayload(validProductionPayload());
  // Simulate the #1087 failure mode: preview "dedicated" name still points at
  // the production API service ID.
  const collidingPreview = validatePreview().map((row) =>
    row.service === "gogocash-api-preview"
      ? { ...row, serviceId: productionServiceIds["gogocash-api"] }
      : row,
  );

  assert.throws(
    () => assertDisjointLaneServiceIds(productionRows, collidingPreview),
    /not unique/,
  );
});

test("service contracts > pre-deploy evidence maps differ per lane", () => {
  assert.equal(
    railwayServiceContracts("production")["gogocash-api"],
    "gogocash-api",
  );
  assert.equal(
    railwayServiceContracts("preview")["gogocash-api"],
    "gogocash-api-preview",
  );
  assert.equal(
    railwayServiceContracts("preview")["gogocash-app"],
    "gogocash-app-preview",
  );
  assert.equal(
    railwayServiceContracts("production")["gogocash-app"],
    "@gogocash/mobile",
  );
  assert.equal(railwayServiceContracts("preview")["mongo-backup"], undefined);
  assert.throws(() => railwayServiceContracts("staging"), /unknown lane/);
});

for (const [name, mutate, expected] of [
  [
    "wrong branch",
    (payload) => {
      payload.data.environment.deploymentTriggers.edges[0].node.branch =
        "preview";
    },
    /expected branch production/,
  ],
  [
    "wrong repository",
    (payload) => {
      payload.data.environment.deploymentTriggers.edges[0].node.repository =
        "attacker/repo";
    },
    /unexpected repository/,
  ],
  [
    "wrong project",
    (payload) => {
      payload.data.project.id = "wrong-project";
    },
    /unexpected project/,
  ],
  [
    "wrong environment",
    (payload) => {
      payload.data.environment.name = "preview";
    },
    /unexpected environment/,
  ],
  [
    "missing service",
    (payload) => {
      payload.data.project.services.edges =
        payload.data.project.services.edges.filter(
          (edge) => edge.node.name !== "gogocash-api",
        );
    },
    /missing service gogocash-api/,
  ],
  [
    "duplicate service",
    (payload) => {
      payload.data.project.services.edges.push(
        payload.data.project.services.edges[0],
      );
    },
    /duplicate service/,
  ],
  [
    "missing trigger",
    (payload) => {
      payload.data.environment.deploymentTriggers.edges.pop();
    },
    /expected exactly one deployment trigger/,
  ],
  [
    "duplicate trigger",
    (payload) => {
      payload.data.environment.deploymentTriggers.edges.push(
        payload.data.environment.deploymentTriggers.edges[0],
      );
    },
    /expected exactly one deployment trigger/,
  ],
]) {
  test(`lane validation > production ${name} fails closed`, () => {
    const payload = validProductionPayload();
    mutate(payload);

    assert.throws(() => validateLanePayload(payload), expected);
  });
}

test("lane validation > preview still watching production branch fails closed", () => {
  // The live failure mode observed 2026-07-28: preview env triggers all
  // pointed at branch=production on shared service IDs.
  const payload = payloadFor(expectedPreviewLane, previewServiceIds, {
    branch: "production",
  });

  assert.throws(() => validatePreview(payload), /expected branch preview/);
});

test("lane validation > preview app floating image tag fails closed", () => {
  const payload = validPreviewPayload();
  const app = payload.data.environment.serviceInstances.edges.find(
    (edge) => edge.node.serviceId === previewServiceIds["gogocash-app-preview"],
  );
  app.node.source.image = "ghcr.io/mygogocash/gogocash-app-web:preview";

  assert.throws(
    () => validatePreview(payload),
    /expected immutable gogocash-app-web GHCR digest/,
  );
});

test("lane validation > preview app dual GitHub and image sources fail closed", () => {
  const payload = validPreviewPayload();
  payload.data.environment.deploymentTriggers.edges.push({
    node: {
      serviceId: previewServiceIds["gogocash-app-preview"],
      repository: expectedPreviewLane.repository,
      branch: "preview",
    },
  });

  assert.throws(
    () => validatePreview(payload),
    /expected no deployment triggers for immutable image delivery/,
  );
});

test("lane validation > preview app wrong GHCR repository fails closed", () => {
  const payload = validPreviewPayload();
  const app = payload.data.environment.serviceInstances.edges.find(
    (edge) => edge.node.serviceId === previewServiceIds["gogocash-app-preview"],
  );
  app.node.source.image =
    "ghcr.io/attacker/gogocash-app-web@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

  assert.throws(
    () => validatePreview(payload),
    /expected immutable gogocash-app-web GHCR digest/,
  );
});

test("lane validation > preview app missing service instance fails closed", () => {
  const payload = validPreviewPayload();
  payload.data.environment.serviceInstances.edges =
    payload.data.environment.serviceInstances.edges.filter(
      (edge) =>
        edge.node.serviceId !== previewServiceIds["gogocash-app-preview"],
    );

  assert.throws(
    () => validatePreview(payload),
    /expected exactly one service instance/,
  );
});

test("lane validation > preview missing dedicated services fails with runbook pointer", () => {
  const payload = validPreviewPayload();
  payload.data.project.services.edges = Object.entries(
    productionServiceIds,
  ).map(([name, id]) => ({ node: { id, name } }));

  assert.throws(
    () => validatePreview(payload),
    /railway-preview-service-split/,
  );
});

test("lane validation > preview app requires an authorized exact digest", () => {
  assert.throws(
    () => validateLanePayload(validPreviewPayload(), expectedPreviewLane),
    /missing authorized exact image/,
  );
});

test("lane validation > another digest from the same package fails closed", () => {
  const differentImage =
    "ghcr.io/mygogocash/gogocash-app-web@sha256:" + "b".repeat(64);

  assert.throws(
    () =>
      validateLanePayload(validPreviewPayload(), expectedPreviewLane, {
        expectedImages: {
          "gogocash-app-preview": differentImage,
        },
      }),
    /does not match the authorized exact digest/,
  );
});

test("lane validation > authorized image environment resolves fail closed", () => {
  assert.deepEqual(
    resolveExpectedImages(expectedPreviewLane, {
      RAILWAY_EXPECTED_PREVIEW_APP_IMAGE: previewAppImage,
    }),
    previewValidation.expectedImages,
  );
  assert.throws(
    () => resolveExpectedImages(expectedPreviewLane, {}),
    /RAILWAY_EXPECTED_PREVIEW_APP_IMAGE must contain/,
  );
});

test("lane validation > GraphQL errors fail closed without rendering payload", () => {
  assert.throws(
    () =>
      validateLanePayload({
        errors: [{ message: "secret-sentinel-auth-detail" }],
      }),
    /^Error: Railway GraphQL returned errors$/,
  );
});
