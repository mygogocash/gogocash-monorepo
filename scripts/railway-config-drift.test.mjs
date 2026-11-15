import assert from "node:assert/strict";
import test from "node:test";

import { checkRailwayConfigDrift } from "./railway-config-drift.mjs";

const CONFIGS = {
  "apps/api/railway.json": {
    build: {
      builder: "DOCKERFILE",
      watchPatterns: ["apps/api/**", "packages/**", "package.json"],
    },
    deploy: {
      numReplicas: 1,
      sleepApplication: false,
      healthcheckPath: "/health",
    },
  },
  "apps/admin/railway.json": {
    build: {
      builder: "DOCKERFILE",
      watchPatterns: ["apps/admin/**", "packages/**", "package.json"],
    },
    deploy: {
      numReplicas: 1,
      sleepApplication: false,
      healthcheckPath: "/signin",
    },
  },
  "apps/app/railway.json": {
    build: {
      builder: "DOCKERFILE",
      watchPatterns: ["apps/app/**", "packages/**", "package.json"],
    },
    deploy: {
      numReplicas: 1,
      sleepApplication: false,
      healthcheckPath: "/",
    },
  },
  "apps/api/railway.worker.json": {
    build: {
      builder: "DOCKERFILE",
      watchPatterns: ["apps/api/**", "packages/**", "package.json"],
    },
    deploy: {
      numReplicas: 1,
      sleepApplication: false,
      startCommand: "node /app/apps/api/dist/worker",
    },
  },
  "scripts/backup/railway.json": {
    build: { builder: "DOCKERFILE" },
    deploy: {
      numReplicas: 1,
      restartPolicyType: "NEVER",
      cronSchedule: "0 17 * * *",
    },
  },
};

function service(name, config, { kind = "always-on", overrides = {} } = {}) {
  const deploy = {
    ...(config.deploy ?? {}),
    multiRegionConfig: {
      "asia-southeast1-eqsg3a": { numReplicas: 1 },
    },
  };
  return {
    serviceName: name,
    cronSchedule: kind === "cron" ? config.deploy.cronSchedule : null,
    latestDeployment: {
      status: "SUCCESS",
      instances:
        kind === "cron"
          ? [{ status: "EXITED" }]
          : [{ status: "RUNNING" }],
      meta: {
        serviceManifest: {
          build: { ...config.build },
          deploy,
        },
        variables: {
          MONGO_URI: "must-never-appear-in-report",
        },
      },
    },
    ...overrides,
  };
}

function status(environment, nodes) {
  return {
    environments: {
      edges: [
        {
          node: {
            name: environment,
            serviceInstances: { edges: nodes.map((node) => ({ node })) },
          },
        },
      ],
    },
  };
}

const readConfig = (path) => structuredClone(CONFIGS[path]);

test("production report proves always-on replicas plus the completed backup cron", () => {
  const nodes = [
    service("gogocash-api", CONFIGS["apps/api/railway.json"]),
    service("gogocash-admin", CONFIGS["apps/admin/railway.json"]),
    service("@gogocash/mobile", CONFIGS["apps/app/railway.json"]),
    service("gogocash-worker", CONFIGS["apps/api/railway.worker.json"]),
    service("mongo-backup", CONFIGS["scripts/backup/railway.json"], {
      kind: "cron",
    }),
  ];
  const report = checkRailwayConfigDrift({
    status: status("production", nodes),
    environment: "production",
    configRef: "origin/production",
    readConfig,
  });

  assert.equal(report.result, "in-sync");
  assert.equal(report.services.length, 5);
  assert.equal(
    JSON.stringify(report).includes("must-never-appear-in-report"),
    false,
  );
});

test("fails closed when dashboard sleep/replica state drifts from config", () => {
  const api = service("gogocash-api-preview", CONFIGS["apps/api/railway.json"]);
  api.latestDeployment.meta.serviceManifest.deploy.sleepApplication = true;
  api.latestDeployment.meta.serviceManifest.deploy.numReplicas = 2;
  const nodes = [
    api,
    service("gogocash-admin-preview", CONFIGS["apps/admin/railway.json"]),
    service("gogocash-app-preview", CONFIGS["apps/app/railway.json"]),
  ];

  const report = checkRailwayConfigDrift({
    status: status("preview", nodes),
    environment: "preview",
    readConfig,
  });
  const apiReport = report.services.find(
    (candidate) => candidate.service === "gogocash-api-preview",
  );

  assert.equal(report.result, "drift");
  assert.deepEqual(apiReport.errors, [
    "availability:numReplicas",
    "availability:sleepApplication",
    "config:deploy.numReplicas",
    "config:deploy.sleepApplication",
  ]);
});

test("reports missing dedicated preview services without serializing the raw payload", () => {
  const report = checkRailwayConfigDrift({
    status: status("preview", [
      service("gogocash-api-preview", CONFIGS["apps/api/railway.json"]),
    ]),
    environment: "preview",
    readConfig,
  });

  assert.equal(report.result, "drift");
  assert.deepEqual(
    report.services
      .filter((candidate) => candidate.status === "missing")
      .map((candidate) => candidate.service),
    ["gogocash-admin-preview", "gogocash-app-preview"],
  );
});

test("preview contract rejects the shared production service names", () => {
  // Shared names are the #1087 failure mode. Drift must look for the
  // dedicated -preview services, not the production ones still present in
  // the forked environment.
  const report = checkRailwayConfigDrift({
    status: status("preview", [
      service("gogocash-api", CONFIGS["apps/api/railway.json"]),
      service("gogocash-admin", CONFIGS["apps/admin/railway.json"]),
      service("@gogocash/mobile", CONFIGS["apps/app/railway.json"]),
    ]),
    environment: "preview",
    readConfig,
  });

  assert.equal(report.result, "drift");
  assert.deepEqual(
    report.services.map((candidate) => candidate.service).sort(),
    [
      "gogocash-admin-preview",
      "gogocash-api-preview",
      "gogocash-app-preview",
    ],
  );
  assert.ok(report.services.every((candidate) => candidate.status === "missing"));
});

test("cron contract detects schedule drift without requiring a running instance", () => {
  const nodes = [
    service("gogocash-api", CONFIGS["apps/api/railway.json"]),
    service("gogocash-admin", CONFIGS["apps/admin/railway.json"]),
    service("@gogocash/mobile", CONFIGS["apps/app/railway.json"]),
    service("gogocash-worker", CONFIGS["apps/api/railway.worker.json"]),
    service("mongo-backup", CONFIGS["scripts/backup/railway.json"], {
      kind: "cron",
      overrides: { cronSchedule: "0 0 * * *" },
    }),
  ];
  const report = checkRailwayConfigDrift({
    status: status("production", nodes),
    environment: "production",
    readConfig,
  });
  const backup = report.services.find(
    (candidate) => candidate.service === "mongo-backup",
  );

  assert.deepEqual(backup.errors, ["cron:schedule"]);
});

test("production worker is checked against apps/api/railway.worker.json", () => {
  const worker = service(
    "gogocash-worker",
    CONFIGS["apps/api/railway.worker.json"],
  );
  worker.latestDeployment.meta.serviceManifest.deploy.startCommand =
    "node /app/apps/api/dist/main";
  const nodes = [
    service("gogocash-api", CONFIGS["apps/api/railway.json"]),
    service("gogocash-admin", CONFIGS["apps/admin/railway.json"]),
    service("@gogocash/mobile", CONFIGS["apps/app/railway.json"]),
    worker,
    service("mongo-backup", CONFIGS["scripts/backup/railway.json"], {
      kind: "cron",
    }),
  ];
  const report = checkRailwayConfigDrift({
    status: status("production", nodes),
    environment: "production",
    readConfig,
  });
  const workerReport = report.services.find(
    (candidate) => candidate.service === "gogocash-worker",
  );

  assert.equal(report.result, "drift");
  assert.equal(workerReport.kind, "always-on");
  assert.deepEqual(workerReport.errors, ["config:deploy.startCommand"]);
});

test("production report names the worker as missing when Railway omits it", () => {
  const report = checkRailwayConfigDrift({
    status: status("production", [
      service("gogocash-api", CONFIGS["apps/api/railway.json"]),
      service("gogocash-admin", CONFIGS["apps/admin/railway.json"]),
      service("@gogocash/mobile", CONFIGS["apps/app/railway.json"]),
      service("mongo-backup", CONFIGS["scripts/backup/railway.json"], {
        kind: "cron",
      }),
    ]),
    environment: "production",
    readConfig,
  });

  assert.deepEqual(
    report.services
      .filter((candidate) => candidate.status === "missing")
      .map((candidate) => candidate.service),
    ["gogocash-worker"],
  );
});
