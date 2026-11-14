#!/usr/bin/env node

/**
 * Railway lane trigger contract.
 *
 * Production and preview MUST be separate Railway services. Source triggers are
 * service-scoped in practice: pointing a shared service's preview environment
 * at `preview` also moved production (issue #1087). A green health endpoint or
 * a branch pointer on a shared service is not exact-SHA isolation.
 *
 * This script is fail-closed and value-free: it never queries variables/config.
 */

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const PROJECT = Object.freeze({
  projectId: "9b10473a-2831-4115-a69d-091e41f0511f",
  projectName: "GoGoCash",
  repository: "mygogocash/gogocash-monorepo",
});

export const APP_WEB_IMAGE_REF_PATTERN =
  /^ghcr\.io\/mygogocash\/gogocash-app-web@sha256:[0-9a-f]{64}$/;

export const expectedProductionLane = Object.freeze({
  ...PROJECT,
  environmentId: "b24540c5-dc62-4585-9285-86485e86a399",
  environmentName: "production",
  services: Object.freeze([
    "@gogocash/mobile",
    "gogocash-admin",
    "gogocash-api",
    "mongo-backup",
    "gogocash-worker",
  ]),
});

/**
 * Preview lane — SEPARATE services from production (issue #1087).
 * Naming follows the existing `mongo-preview` precedent: preview-only services
 * created against the forked preview environment so they do not appear in
 * production. Domains stay on api-preview / admin-preview / preview hosts.
 */
export const expectedPreviewLane = Object.freeze({
  ...PROJECT,
  environmentId: "477ad843-3947-4392-9ff7-817c5d2d8d52",
  environmentName: "preview",
  services: Object.freeze([
    "gogocash-app-preview",
    "gogocash-admin-preview",
    "gogocash-api-preview",
  ]),
  imageSources: Object.freeze({
    "gogocash-app-preview": Object.freeze({
      pattern: APP_WEB_IMAGE_REF_PATTERN,
      expectedEnv: "RAILWAY_EXPECTED_PREVIEW_APP_IMAGE",
    }),
  }),
});

export const LANES = Object.freeze({
  production: expectedProductionLane,
  preview: expectedPreviewLane,
});

/**
 * Railway's edge stamps x-railway-request-id on every response it serves,
 * including behind the Cloudflare proxy. A response without it never reached
 * Railway: on 2026-10-16 a leftover Cloudflare Worker route
 * (preview.gogocash.co/* → static assets) kept serving a frozen build, so
 * redeploying the Railway service could not change the served commit.
 * Returns null when Railway served the response (or no headers were given),
 * otherwise a sentence naming the edge evidence and the likely cause.
 */
export function describeNonRailwayOrigin(url, headers) {
  if (!headers || headers.get("x-railway-request-id")) return null;
  const host = new URL(url).host;
  const cacheStatus = headers.get("cf-cache-status") ?? "absent";
  const server = headers.get("server") ?? "absent";
  return (
    `${host} is not served by Railway (no x-railway-request-id header; ` +
    `cf-cache-status: ${cacheStatus}, server: ${server}). Likely cause: a ` +
    `Cloudflare Worker route on ${host}/* answering instead of Railway`
  );
}

// This query is deliberately narrow. Environment config and variable fields
// are excluded because Railway can return decrypted values from those surfaces.
// Service instance source contains only the repository/image selector required
// to prove that app preview is pinned to an immutable, injected GHCR artifact.
export const LANE_QUERY = `
  query LaneTriggers($projectId: String!, $environmentId: String!) {
    project(id: $projectId) {
      id
      name
      services {
        edges {
          node {
            id
            name
          }
        }
      }
    }
    environment(id: $environmentId, projectId: $projectId) {
      id
      name
      deploymentTriggers {
        edges {
          node {
            branch
            repository
            serviceId
          }
        }
      }
      serviceInstances {
        edges {
          node {
            serviceId
            source {
              image
              repo
            }
            latestDeployment {
              id
              status
              meta
            }
          }
        }
      }
    }
  }
`;

/**
 * Private GHCR image pulls need Railway registry credentials on the deployment
 * manifest. Presence-only — never return or print username/password material.
 * Incident 2026-07-29: three gogocash-app-preview CREATE_CONTAINER failures
 * with "unable to connect to the registry" when credentials were absent.
 */
export function assertPrivateRegistryCredentials(meta, serviceName) {
  const deploy =
    meta &&
    typeof meta === "object" &&
    meta.serviceManifest &&
    typeof meta.serviceManifest === "object"
      ? meta.serviceManifest.deploy
      : null;
  const creds =
    deploy && typeof deploy === "object" ? deploy.registryCredentials : null;
  if (
    !creds ||
    typeof creds !== "object" ||
    creds.username == null ||
    creds.password == null
  ) {
    throw new Error(
      `${serviceName}: private GHCR image source requires private registry credentials ` +
        `(Railway → Settings → Source → Registry Credentials; PAT with read:packages)`,
    );
  }
}

function requireRecord(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Railway response is missing ${label}`);
  }
  return value;
}

function requireEdges(connection, label) {
  const record = requireRecord(connection, label);
  if (!Array.isArray(record.edges)) {
    throw new Error(`Railway response is missing ${label}.edges`);
  }
  return record.edges.map((edge, index) =>
    requireRecord(
      requireRecord(edge, `${label}.edges[${index}]`).node,
      `${label}.node`,
    ),
  );
}

export function validateLanePayload(
  payload,
  expected = expectedProductionLane,
  { expectedImages = {} } = {},
) {
  const root = requireRecord(payload, "root");
  if (Array.isArray(root.errors) && root.errors.length > 0) {
    throw new Error("Railway GraphQL returned errors");
  }

  const data = requireRecord(root.data, "data");
  const project = requireRecord(data.project, "project");
  const environment = requireRecord(data.environment, "environment");

  if (
    project.id !== expected.projectId ||
    project.name !== expected.projectName
  ) {
    throw new Error("Railway returned an unexpected project");
  }
  if (
    environment.id !== expected.environmentId ||
    environment.name !== expected.environmentName
  ) {
    throw new Error("Railway returned an unexpected environment");
  }

  const services = requireEdges(project.services, "project.services");
  const servicesByName = new Map();
  for (const service of services) {
    if (typeof service.id !== "string" || typeof service.name !== "string") {
      throw new Error("Railway returned an invalid service");
    }
    if (servicesByName.has(service.name)) {
      throw new Error(`Railway returned duplicate service ${service.name}`);
    }
    servicesByName.set(service.name, service);
  }

  const triggers = requireEdges(
    environment.deploymentTriggers,
    "environment.deploymentTriggers",
  );
  const serviceInstances = requireEdges(
    environment.serviceInstances,
    "environment.serviceInstances",
  );

  return expected.services.map((serviceName) => {
    const service = servicesByName.get(serviceName);
    if (!service) {
      throw new Error(
        `Railway is missing service ${serviceName} ` +
          `(${expected.environmentName} lane requires a dedicated service; ` +
          `see docs/railway-preview-service-split.md)`,
      );
    }

    const matchingTriggers = triggers.filter(
      (trigger) => trigger.serviceId === service.id,
    );
    const imageContract = expected.imageSources?.[serviceName];
    if (imageContract) {
      if (matchingTriggers.length !== 0) {
        throw new Error(
          `${serviceName}: expected no deployment triggers for immutable image delivery, found ${matchingTriggers.length}`,
        );
      }

      const matchingInstances = serviceInstances.filter(
        (instance) => instance.serviceId === service.id,
      );
      if (matchingInstances.length !== 1) {
        throw new Error(
          `${serviceName}: expected exactly one service instance in ${expected.environmentName}, found ${matchingInstances.length}`,
        );
      }

      const source = requireRecord(
        matchingInstances[0].source,
        `${serviceName}.source`,
      );
      if (source.repo != null) {
        throw new Error(
          `${serviceName}: immutable image delivery must not retain a GitHub repository source`,
        );
      }
      if (
        typeof source.image !== "string" ||
        !imageContract.pattern.test(source.image)
      ) {
        throw new Error(
          `${serviceName}: expected immutable gogocash-app-web GHCR digest`,
        );
      }
      const authorizedImage = expectedImages[serviceName];
      if (
        typeof authorizedImage !== "string" ||
        !imageContract.pattern.test(authorizedImage)
      ) {
        throw new Error(
          `${serviceName}: missing authorized exact image from ${imageContract.expectedEnv}`,
        );
      }
      if (source.image !== authorizedImage) {
        throw new Error(
          `${serviceName}: configured image does not match the authorized exact digest`,
        );
      }

      const latestDeployment = matchingInstances[0].latestDeployment;
      if (!latestDeployment || typeof latestDeployment !== "object") {
        throw new Error(
          `${serviceName}: missing latestDeployment for private image registry credential check`,
        );
      }
      assertPrivateRegistryCredentials(latestDeployment.meta, serviceName);

      return {
        lane: expected.environmentName,
        service: serviceName,
        serviceId: service.id,
        delivery: "image",
        image: source.image,
        registryCredentials: "present",
      };
    }

    if (matchingTriggers.length !== 1) {
      throw new Error(
        `${serviceName}: expected exactly one deployment trigger in ${expected.environmentName}, found ${matchingTriggers.length}`,
      );
    }

    const [trigger] = matchingTriggers;
    if (trigger.repository !== expected.repository) {
      throw new Error(`${serviceName}: unexpected repository`);
    }
    if (trigger.branch !== expected.environmentName) {
      throw new Error(
        `${serviceName}: expected branch ${expected.environmentName}`,
      );
    }

    return {
      lane: expected.environmentName,
      service: serviceName,
      serviceId: service.id,
      delivery: "github",
      repository: trigger.repository,
      branch: trigger.branch,
    };
  });
}

export function resolveExpectedImages(expected, environment = process.env) {
  const expectedImages = {};
  for (const [serviceName, imageContract] of Object.entries(
    expected.imageSources ?? {},
  )) {
    const image = environment[imageContract.expectedEnv];
    if (typeof image !== "string" || !imageContract.pattern.test(image)) {
      throw new Error(
        `${serviceName}: ${imageContract.expectedEnv} must contain the authorized exact GHCR digest`,
      );
    }
    expectedImages[serviceName] = image;
  }
  return expectedImages;
}

/**
 * Production and preview must not share service IDs for deployable surfaces.
 * Shared IDs are the root cause of #1087: a trigger edit races both lanes.
 */
export function assertDisjointLaneServiceIds(productionRows, previewRows) {
  const productionIds = new Map(
    productionRows.map((row) => [row.serviceId, row.service]),
  );
  const collisions = [];
  for (const row of previewRows) {
    const productionName = productionIds.get(row.serviceId);
    if (productionName) {
      collisions.push(
        `${row.service} shares serviceId with production ${productionName}`,
      );
    }
  }
  if (collisions.length > 0) {
    throw new Error(
      `preview/production service maps are not unique:\n  ${collisions.join("\n  ")}`,
    );
  }
}

/** Evidence-name → Railway service name, per lane. Used by pre-deploy-verify. */
export function railwayServiceContracts(lane) {
  if (lane === "production") {
    return Object.freeze({
      "gogocash-api": "gogocash-api",
      "gogocash-admin": "gogocash-admin",
      "gogocash-app": "@gogocash/mobile",
      "mongo-backup": "mongo-backup",
      "gogocash-worker": "gogocash-worker",
    });
  }
  if (lane === "preview") {
    return Object.freeze({
      "gogocash-api": "gogocash-api-preview",
      "gogocash-admin": "gogocash-admin-preview",
      "gogocash-app": "gogocash-app-preview",
    });
  }
  throw new Error(`unknown lane: ${lane}`);
}

// Exported for railway-repin-preview-app.mjs and promote-status.mjs, which
// reuse the same narrow read-only query instead of defining their own.
export function readLiveLanePayload(expected) {
  const output = execFileSync(
    "railway",
    [
      "api",
      LANE_QUERY,
      "--variables",
      JSON.stringify({
        projectId: expected.projectId,
        environmentId: expected.environmentId,
      }),
      "--compact",
    ],
    {
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  try {
    return JSON.parse(output);
  } catch {
    throw new Error("Railway returned malformed JSON");
  }
}

function printRows(rows) {
  for (const row of rows) {
    if (row.delivery === "image") {
      process.stdout.write(
        `[railway-lane] ${row.lane} ${row.service} image=${row.image} registryCredentials=${row.registryCredentials}\n`,
      );
      continue;
    }
    process.stdout.write(
      `[railway-lane] ${row.lane} ${row.service} repository=${row.repository} branch=${row.branch}\n`,
    );
  }
}

export function main(argv = process.argv.slice(2)) {
  // Default stays production so `npm run railway:lane-check` remains the
  // pre-promote gate while dedicated preview services are still being
  // provisioned (issue #1087). Use `preview` or `all` explicitly for the
  // companion / uniqueness checks.
  const laneArg = argv[0] ?? "production";
  if (!["production", "preview", "all"].includes(laneArg)) {
    throw new Error("usage: railway-lane-check.mjs [production|preview|all]");
  }

  const lanes = laneArg === "all" ? ["production", "preview"] : [laneArg];
  const verified = {};

  for (const lane of lanes) {
    const expected = LANES[lane];
    const rows = validateLanePayload(readLiveLanePayload(expected), expected, {
      expectedImages: resolveExpectedImages(expected),
    });
    printRows(rows);
    process.stdout.write(`[railway-lane] ${lane} trigger contract verified\n`);
    verified[lane] = rows;
  }

  if (laneArg === "all") {
    assertDisjointLaneServiceIds(verified.production, verified.preview);
    process.stdout.write(
      "[railway-lane] preview/production service maps are unique\n",
    );
  }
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
    process.stderr.write(`[railway-lane] FAILED: ${message}\n`);
    process.exitCode = 1;
  }
}
