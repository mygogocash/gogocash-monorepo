import assert from "node:assert/strict";
import test from "node:test";

import {
  LANE_QUERY,
  assertDisjointLaneServiceIds,
  expectedPreviewLane,
  expectedProductionLane,
  railwayServiceContracts,
  validateLanePayload,
} from "./railway-lane-check.mjs";

const productionServiceIds = {
  "@gogocash/mobile": "mobile-id",
  "gogocash-admin": "admin-id",
  "gogocash-api": "api-id",
  "mongo-backup": "backup-id",
};

const previewServiceIds = {
  "gogocash-app-preview": "app-preview-id",
  "gogocash-admin-preview": "admin-preview-id",
  "gogocash-api-preview": "api-preview-id",
};

function payloadFor(expected, serviceIds, { branch } = {}) {
  const watchBranch = branch ?? expected.environmentName;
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
          edges: Object.entries(serviceIds).map(([, serviceId]) => ({
            node: {
              serviceId,
              repository: expected.repository,
              branch: watchBranch,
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

test("lane query > selects trigger metadata without variables or config", () => {
  assert.match(LANE_QUERY, /deploymentTriggers/);
  assert.doesNotMatch(LANE_QUERY, /\bconfig\b/);
  assert.doesNotMatch(LANE_QUERY, /\bvariables\b/);
});

test("lane contracts > preview services are dedicated and disjoint from production names", () => {
  assert.deepEqual([...expectedPreviewLane.services], [
    "gogocash-app-preview",
    "gogocash-admin-preview",
    "gogocash-api-preview",
  ]);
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
    ],
  );
});

test("lane validation > correct preview map passes with dedicated services", () => {
  const rows = validateLanePayload(
    validPreviewPayload(),
    expectedPreviewLane,
  );

  assert.deepEqual(
    rows.map(({ service, branch, lane }) => ({ service, branch, lane })),
    [
      {
        service: "gogocash-app-preview",
        branch: "preview",
        lane: "preview",
      },
      {
        service: "gogocash-admin-preview",
        branch: "preview",
        lane: "preview",
      },
      {
        service: "gogocash-api-preview",
        branch: "preview",
        lane: "preview",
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
  const previewRows = validateLanePayload(
    validPreviewPayload(),
    expectedPreviewLane,
  );

  assert.doesNotThrow(() =>
    assertDisjointLaneServiceIds(productionRows, previewRows),
  );
});

test("lane uniqueness > shared service ID fails closed", () => {
  const productionRows = validateLanePayload(validProductionPayload());
  // Simulate the #1087 failure mode: preview "dedicated" name still points at
  // the production API service ID.
  const collidingPreview = validateLanePayload(
    validPreviewPayload(),
    expectedPreviewLane,
  ).map((row) =>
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
  assert.equal(railwayServiceContracts("production")["gogocash-api"], "gogocash-api");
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
      payload.data.project.services.edges = payload.data.project.services.edges.filter(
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

  assert.throws(
    () => validateLanePayload(payload, expectedPreviewLane),
    /expected branch preview/,
  );
});

test("lane validation > preview missing dedicated services fails with runbook pointer", () => {
  const payload = validPreviewPayload();
  payload.data.project.services.edges = Object.entries(productionServiceIds).map(
    ([name, id]) => ({ node: { id, name } }),
  );

  assert.throws(
    () => validateLanePayload(payload, expectedPreviewLane),
    /railway-preview-service-split/,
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
