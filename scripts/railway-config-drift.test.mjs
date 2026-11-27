import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkRailwayConfigDrift } from "./railway-config-drift.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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
// The tests up to the preview contract section plant drift against an
// always-on file. Each preview path serves its production twin to them, so
// they still prove what they proved before preview read its own files.
for (const app of ["api", "admin", "app"]) {
  CONFIGS[`apps/${app}/railway.preview.json`] = structuredClone(
    CONFIGS[`apps/${app}/railway.json`],
  );
}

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

// The preview contract. Preview runs apps/*/railway.preview.json with sleep
// on (#1979), so each preview service is compared with that file, read here
// from the repository itself.

const repoConfig = (path) =>
  JSON.parse(readFileSync(resolve(repoRoot, path), "utf8"));

const PREVIEW_FILES = {
  "gogocash-api-preview": "apps/api/railway.preview.json",
  "gogocash-admin-preview": "apps/admin/railway.preview.json",
  "gogocash-app-preview": "apps/app/railway.preview.json",
};
const PRODUCTION_FILES = {
  "gogocash-api": "apps/api/railway.json",
  "gogocash-admin": "apps/admin/railway.json",
  "@gogocash/mobile": "apps/app/railway.json",
  "gogocash-worker": "apps/api/railway.worker.json",
  "mongo-backup": "scripts/backup/railway.json",
};
// The always-on file a preview file is the sleeping twin of. The scheduled
// runs up to 25 Nov compared the preview services with it.
const twin = (path) => path.replace(/\.preview\.json$/, ".json");

const RECORDED = repoConfig(
  "scripts/fixtures/railway-config-drift/preview-recorded-2026-11-25.json",
);
const LIVE_APP_IMAGE =
  RECORDED.serviceSettings["gogocash-app-preview"].source.image;
const OTHER_APP_IMAGE = `ghcr.io/mygogocash/gogocash-app-web@sha256:${"0".repeat(64)}`;

const errorsOf = (report, name) =>
  report.services.find((candidate) => candidate.service === name)?.errors;
const errorsByService = (report) =>
  Object.fromEntries(
    report.services.map((candidate) => [candidate.service, candidate.errors]),
  );

// A preview service exactly as its own file describes it, asleep as the file
// allows. The app is image-sourced: Railway builds nothing for it, so its
// manifest says RAILPACK and no Dockerfile, as the live settings do.
function previewNode(
  name,
  { status = "SLEEPING", image = LIVE_APP_IMAGE } = {},
) {
  const config = repoConfig(PREVIEW_FILES[name]);
  const imageSourced = name === "gogocash-app-preview";
  return {
    serviceName: name,
    cronSchedule: null,
    source: imageSourced
      ? { image, repo: null }
      : { image: null, repo: "mygogocash/gogocash-monorepo" },
    latestDeployment: {
      status,
      instances: [{ status: "RUNNING" }],
      meta: {
        ...(imageSourced ? { image } : {}),
        serviceManifest: {
          build: imageSourced
            ? { ...config.build, builder: "RAILPACK", dockerfilePath: null }
            : { ...config.build },
          deploy: {
            ...config.deploy,
            ...(imageSourced
              ? {
                  registryCredentials: {
                    username: "encrypted-username-sentinel",
                    password: "encrypted-password-sentinel",
                  },
                }
              : {}),
          },
        },
        variables: { MONGO_URI: "must-never-appear-in-report" },
      },
    },
  };
}

const previewNodes = (options) =>
  Object.keys(PREVIEW_FILES).map((name) => previewNode(name, options));

function checkPreview({
  nodes = previewNodes(),
  payload = status("preview", nodes),
  readConfig: reader = repoConfig,
  expectedImages = {},
} = {}) {
  return checkRailwayConfigDrift({
    status: payload,
    environment: "preview",
    readConfig: reader,
    expectedImages: {
      "gogocash-app-preview": LIVE_APP_IMAGE,
      ...expectedImages,
    },
  });
}

// A different value of the same type, so the planted field is the only change.
function plant(value) {
  if (Array.isArray(value)) return [...value, "planted/**"];
  if (typeof value === "string") return `${value}-planted`;
  if (typeof value === "number") return value + 1;
  if (typeof value === "boolean") return !value;
  if (value === null) return "planted";
  throw new Error(`no planted value for ${JSON.stringify(value)}`);
}

test("preview: each service is compared with its railway.preview.json, and asleep as that file allows it is in sync", () => {
  for (const path of Object.values(PREVIEW_FILES)) {
    assert.equal(repoConfig(path).deploy.sleepApplication, true, path);
  }
  const paths = [];
  const report = checkPreview({
    readConfig: (path) => {
      paths.push(path);
      return repoConfig(path);
    },
  });

  assert.deepEqual(paths.sort(), Object.values(PREVIEW_FILES).sort());
  assert.equal(report.result, "in-sync", JSON.stringify(report.services));
  assert.deepEqual(
    report.services.map((candidate) => candidate.status),
    ["SLEEPING", "SLEEPING", "SLEEPING"],
  );
  const rendered = JSON.stringify(report);
  for (const secret of [
    "must-never-appear-in-report",
    "encrypted-username-sentinel",
    "encrypted-password-sentinel",
  ]) {
    assert.equal(rendered.includes(secret), false, secret);
  }
});

test("preview: a planted drift in each field of each railway.preview.json fails", () => {
  const cases = [];
  for (const [name, path] of Object.entries(PREVIEW_FILES)) {
    const config = repoConfig(path);
    for (const section of ["build", "deploy"]) {
      for (const key of Object.keys(config[section])) {
        // The image-sourced app is compared on its digest instead (below).
        const replaced =
          name === "gogocash-app-preview" &&
          section === "build" &&
          ["builder", "dockerfilePath"].includes(key);
        if (!replaced) cases.push({ name, section, key });
      }
    }
  }
  // api 3 + 8, admin 3 + 7, app 1 + 8: every field the three files set.
  assert.equal(cases.length, 30);

  for (const { name, section, key } of cases) {
    const label = `${name} ${section}.${key}`;
    const nodes = previewNodes();
    const manifest = nodes.find((node) => node.serviceName === name)
      .latestDeployment.meta.serviceManifest[section];
    manifest[key] = plant(manifest[key]);
    const report = checkPreview({ nodes });

    assert.equal(report.result, "drift", label);
    assert.deepEqual(
      errorsOf(report, name).filter((error) => error.startsWith("config:")),
      [`config:${section}.${key}`],
      label,
    );
    for (const other of Object.keys(PREVIEW_FILES)) {
      if (other !== name) assert.deepEqual(errorsOf(report, other), [], label);
    }
  }
});

test("preview: a railway.preview.json planted with sleepApplication: false fails its sleeping service", () => {
  for (const name of Object.keys(PREVIEW_FILES)) {
    const report = checkPreview({
      readConfig: (path) => {
        const file = repoConfig(path);
        if (path === PREVIEW_FILES[name]) file.deploy.sleepApplication = false;
        return file;
      },
    });

    assert.deepEqual(
      errorsOf(report, name),
      [
        "availability:sleepApplication",
        "config:deploy.sleepApplication",
        "deployment:status:SLEEPING",
      ],
      name,
    );
    for (const other of Object.keys(PREVIEW_FILES)) {
      if (other !== name) assert.deepEqual(errorsOf(report, other), [], name);
    }
  }
});

test("preview: a service that may sleep still fails on any other status, and with no running instance", () => {
  for (const deploymentStatus of [
    "FAILED",
    "CRASHED",
    "BUILDING",
    "DEPLOYING",
    "REMOVED",
  ]) {
    const report = checkPreview({
      nodes: previewNodes({ status: deploymentStatus }),
    });
    for (const name of Object.keys(PREVIEW_FILES)) {
      assert.deepEqual(
        errorsOf(report, name),
        [`deployment:status:${deploymentStatus}`],
        `${name} ${deploymentStatus}`,
      );
    }
  }

  assert.equal(
    checkPreview({ nodes: previewNodes({ status: "SUCCESS" }) }).result,
    "in-sync",
  );

  const exited = previewNodes();
  for (const node of exited) {
    node.latestDeployment.instances = [{ status: "EXITED" }];
  }
  const report = checkPreview({ nodes: exited });
  for (const name of Object.keys(PREVIEW_FILES)) {
    assert.deepEqual(
      errorsOf(report, name),
      ["availability:no-running-instance"],
      name,
    );
  }
});

test("preview: an app image other than the lane tag's digest fails, on the service and on its deployment", () => {
  const appOf = (nodes) =>
    nodes.find((node) => node.serviceName === "gogocash-app-preview");

  const configured = previewNodes();
  appOf(configured).source.image = OTHER_APP_IMAGE;
  assert.deepEqual(
    errorsOf(checkPreview({ nodes: configured }), "gogocash-app-preview"),
    ["image:configured"],
  );

  const deployed = previewNodes();
  appOf(deployed).latestDeployment.meta.image = OTHER_APP_IMAGE;
  assert.deepEqual(
    errorsOf(checkPreview({ nodes: deployed }), "gogocash-app-preview"),
    ["image:deployed"],
  );

  // The lane tag moved on, and Railway still runs the old digest.
  const moved = checkPreview({
    expectedImages: { "gogocash-app-preview": OTHER_APP_IMAGE },
  });
  assert.equal(moved.result, "drift");
  assert.deepEqual(errorsOf(moved, "gogocash-app-preview"), [
    "image:configured",
    "image:deployed",
  ]);
});

test("preview: with no exact expected digest (the GHCR read failed or returned nothing) the app is drift, never in sync", () => {
  for (const expected of [
    undefined,
    "",
    "ghcr.io/mygogocash/gogocash-app-web:preview",
    `ghcr.io/mygogocash/gogocash-api@sha256:${"a".repeat(64)}`,
    `ghcr.io/mygogocash/gogocash-app-web@sha256:${"A".repeat(64)}`,
    `${LIVE_APP_IMAGE}\n`,
  ]) {
    const label = String(JSON.stringify(expected));
    const report = checkPreview({
      expectedImages: { "gogocash-app-preview": expected },
    });
    assert.equal(report.result, "drift", label);
    assert.deepEqual(
      errorsOf(report, "gogocash-app-preview"),
      ["image:expected:missing"],
      label,
    );
  }
});

test("CLI: the preview check reads the expected digest from RAILWAY_EXPECTED_PREVIEW_APP_IMAGE and exits 1 without it", () => {
  const script = resolve(repoRoot, "scripts/railway-config-drift.mjs");
  const input = JSON.stringify(status("preview", previewNodes()));
  const run = (env) =>
    spawnSync(
      process.execPath,
      [script, "--environment", "preview", "--config-ref", "working-tree"],
      {
        cwd: repoRoot,
        encoding: "utf8",
        input,
        env: { PATH: process.env.PATH, ...env },
      },
    );

  for (const env of [{}, { RAILWAY_EXPECTED_PREVIEW_APP_IMAGE: "" }]) {
    const result = run(env);
    const label = JSON.stringify(env);
    assert.equal(result.status, 1, `${label} ${result.stderr}`);
    const report = JSON.parse(result.stdout);
    assert.equal(report.result, "drift", label);
    assert.deepEqual(
      errorsByService(report),
      {
        "gogocash-api-preview": [],
        "gogocash-admin-preview": [],
        "gogocash-app-preview": ["image:expected:missing"],
      },
      label,
    );
  }

  const read = run({ RAILWAY_EXPECTED_PREVIEW_APP_IMAGE: LIVE_APP_IMAGE });
  assert.equal(read.status, 0, `${read.stdout}\n${read.stderr}`);
  assert.equal(JSON.parse(read.stdout).result, "in-sync");
});

const productionNodes = (configs) => [
  service("gogocash-api", configs["apps/api/railway.json"]),
  service("gogocash-admin", configs["apps/admin/railway.json"]),
  service("@gogocash/mobile", configs["apps/app/railway.json"]),
  service("gogocash-worker", configs["apps/api/railway.worker.json"]),
  service("mongo-backup", configs["scripts/backup/railway.json"], {
    kind: "cron",
  }),
];

test("production: every service keeps its railway.json and the always-on rules, whatever its file or an expected image says", () => {
  const paths = [];
  const inSync = checkRailwayConfigDrift({
    status: status("production", productionNodes(CONFIGS)),
    environment: "production",
    readConfig: (path) => {
      paths.push(path);
      return structuredClone(CONFIGS[path]);
    },
    expectedImages: {
      "gogocash-app-preview": OTHER_APP_IMAGE,
      "@gogocash/mobile": OTHER_APP_IMAGE,
    },
  });
  assert.deepEqual(paths.sort(), Object.values(PRODUCTION_FILES).sort());
  assert.equal(inSync.result, "in-sync");

  // Asleep with its own file planted sleepApplication: true, an always-on
  // production service still fails: production never sleeps.
  for (const name of [
    "gogocash-api",
    "gogocash-admin",
    "@gogocash/mobile",
    "gogocash-worker",
  ]) {
    const configs = structuredClone(CONFIGS);
    configs[PRODUCTION_FILES[name]].deploy.sleepApplication = true;
    const nodes = productionNodes(configs);
    nodes.find((node) => node.serviceName === name).latestDeployment.status =
      "SLEEPING";
    const report = checkRailwayConfigDrift({
      status: status("production", nodes),
      environment: "production",
      readConfig: (path) => structuredClone(configs[path]),
    });
    assert.deepEqual(
      errorsOf(report, name),
      ["availability:sleepApplication", "deployment:status:SLEEPING"],
      name,
    );
  }

  // The production app is built from its Dockerfile: its builder is still
  // compared, and an expected image does not stand in for it.
  const nodes = productionNodes(CONFIGS);
  nodes.find(
    (node) => node.serviceName === "@gogocash/mobile",
  ).latestDeployment.meta.serviceManifest.build.builder = "RAILPACK";
  const report = checkRailwayConfigDrift({
    status: status("production", nodes),
    environment: "production",
    readConfig,
    expectedImages: { "@gogocash/mobile": OTHER_APP_IMAGE },
  });
  assert.deepEqual(errorsOf(report, "@gogocash/mobile"), [
    "config:build.builder",
  ]);
});

// The 25 Nov recording holds the 02:30 report and each service's settings,
// not the `railway status --json` payload the check reads. This rebuilds each
// latest deployment from them. For each key of the file the 02:30 run
// compared with (railway.json):
// - a key the report did not flag held railway.json's value then;
// - a flagged key of a service built from the repository holds its
//   railway.preview.json value: Railway applies the service's config file
//   when it deploys, which is why the report never flagged admin's builder
//   although admin's settings say RAILPACK;
// - a flagged key of the image-sourced app holds its live setting, or is
//   absent: an image deploy reads no file from the repository.
// Assumed, since neither recording shows them: one RUNNING instance (the
// report flagged no availability:no-running-instance), and a deployed image
// equal to the configured one.
function recordedManifestSection(name, section) {
  const settings = RECORDED.serviceSettings[name];
  const flagged = RECORDED.report.services.find(
    (candidate) => candidate.service === name,
  ).errors;
  const compared = repoConfig(twin(PREVIEW_FILES[name]))[section] ?? {};
  const file = repoConfig(PREVIEW_FILES[name])[section] ?? {};
  const imageSourced = typeof settings.source.image === "string";
  const manifest = structuredClone(settings[section] ?? {});
  for (const key of Object.keys(compared)) {
    if (!flagged.includes(`config:${section}.${key}`)) {
      manifest[key] = structuredClone(compared[key]);
    } else if (!imageSourced && Object.hasOwn(file, key)) {
      manifest[key] = structuredClone(file[key]);
    }
  }
  return manifest;
}

function recordedPreviewStatus() {
  return status(
    "preview",
    RECORDED.report.services.map(({ service: name, status: recorded }) => {
      const { source } = RECORDED.serviceSettings[name];
      return {
        serviceName: name,
        cronSchedule: null,
        source: { image: source.image ?? null, repo: source.repo ?? null },
        latestDeployment: {
          status: recorded,
          instances: [{ status: "RUNNING" }],
          meta: {
            ...(source.image ? { image: source.image } : {}),
            serviceManifest: {
              build: recordedManifestSection(name, "build"),
              deploy: recordedManifestSection(name, "deploy"),
            },
          },
        },
      };
    }),
  );
}

test("recorded 25 Nov: the rebuilt payload reproduces the 02:30 report against railway.json, but for the two build fields the digest replaces", () => {
  const replaced = ["config:build.builder", "config:build.dockerfilePath"];
  const report = checkPreview({
    payload: recordedPreviewStatus(),
    readConfig: (path) => repoConfig(twin(path)),
  });

  assert.deepEqual(
    errorsByService(report),
    Object.fromEntries(
      RECORDED.report.services.map(({ service: name, errors }) => [
        name,
        name === "gogocash-app-preview"
          ? errors.filter((error) => !replaced.includes(error))
          : errors,
      ]),
    ),
  );
});

test("recorded 25 Nov: against railway.preview.json the check still reports app-preview's real drift", () => {
  const report = checkPreview({ payload: recordedPreviewStatus() });
  assert.equal(report.result, "drift");
  assert.deepEqual(errorsByService(report), {
    "gogocash-api-preview": [],
    "gogocash-admin-preview": [],
    "gogocash-app-preview": [
      "config:build.watchPatterns",
      "config:deploy.drainingSeconds",
      "config:deploy.healthcheckTimeout",
      "config:deploy.restartPolicyMaxRetries",
    ],
  });

  // While the drift job cannot read the lane tag, the app also says so.
  const unread = checkPreview({
    payload: recordedPreviewStatus(),
    expectedImages: { "gogocash-app-preview": undefined },
  });
  assert.deepEqual(errorsOf(unread, "gogocash-app-preview"), [
    "config:build.watchPatterns",
    "config:deploy.drainingSeconds",
    "config:deploy.healthcheckTimeout",
    "config:deploy.restartPolicyMaxRetries",
    "image:expected:missing",
  ]);
});
