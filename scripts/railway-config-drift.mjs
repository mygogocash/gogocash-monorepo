#!/usr/bin/env node
import { execFileSync } from "node:child_process";

import { scrubGitEnv } from "./lib/scrub-git-env.mjs";
import { expectedPreviewLane } from "./railway-lane-check.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Preview services are dedicated (issue #1087). Shared service names across
// environments make exact-SHA isolation impossible — see
// docs/railway-preview-service-split.md and scripts/railway-lane-check.mjs.
//
// The check compares each service's latest deployment (its applied
// meta.serviceManifest), not the service settings. Each preview service
// deploys from its apps/*/railway.preview.json, which turns sleep on (#1979),
// so that file is its contract, and `sleepFromConfig` lets it sleep only
// where that file sets sleepApplication: true. Production contracts never
// carry it: a production service that sleeps fails, whatever its file says.
const SERVICE_CONTRACTS = {
  preview: [
    {
      name: "gogocash-api-preview",
      configPath: "apps/api/railway.preview.json",
      kind: "always-on",
      sleepFromConfig: true,
    },
    {
      name: "gogocash-admin-preview",
      configPath: "apps/admin/railway.preview.json",
      kind: "always-on",
      sleepFromConfig: true,
    },
    {
      name: "gogocash-app-preview",
      configPath: "apps/app/railway.preview.json",
      kind: "always-on",
      sleepFromConfig: true,
      // Image-sourced: Railway runs the exact GHCR digest the Images workflow
      // pinned and builds nothing, so the digest is compared instead of the
      // file's build.builder and build.dockerfilePath.
      image: expectedPreviewLane.imageSources["gogocash-app-preview"],
    },
  ],
  production: [
    {
      name: "gogocash-api",
      configPath: "apps/api/railway.json",
      kind: "always-on",
    },
    {
      name: "gogocash-admin",
      configPath: "apps/admin/railway.json",
      kind: "always-on",
    },
    {
      name: "@gogocash/mobile",
      configPath: "apps/app/railway.json",
      kind: "always-on",
    },
    {
      name: "gogocash-worker",
      configPath: "apps/api/railway.worker.json",
      kind: "always-on",
    },
    {
      name: "mongo-backup",
      configPath: "scripts/backup/railway.json",
      kind: "cron",
    },
  ],
};

function parseJson(raw, label) {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${label} is not valid JSON.`);
  }
}

function validateEnvironment(environment) {
  if (!Object.hasOwn(SERVICE_CONTRACTS, environment)) {
    throw new Error("environment must be preview or production.");
  }
}

function defaultConfigReader(configPath, configRef) {
  if (!configRef || configRef === "working-tree") {
    return parseJson(
      readFileSync(resolve(repoRoot, configPath), "utf8"),
      configPath,
    );
  }
  if (!/^(?:origin\/)?(?:preview|production)$/.test(configRef)) {
    throw new Error("config ref must be preview or production.");
  }
  const raw = execFileSync("git", ["show", `${configRef}:${configPath}`], {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: scrubGitEnv(),
  });
  return parseJson(raw, `${configRef}:${configPath}`);
}

function sameValue(expected, actual) {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual) || expected.length !== actual.length) {
      return false;
    }
    const left = [...expected].sort();
    const right = [...actual].sort();
    return left.every((value, index) => sameValue(value, right[index]));
  }
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object") return false;
    return Object.entries(expected).every(([key, value]) =>
      sameValue(value, actual[key]),
    );
  }
  return Object.is(expected, actual);
}

function configDrift(expected, actual, prefix, errors, skip = new Set()) {
  for (const [key, value] of Object.entries(expected)) {
    if (skip.has(key)) continue;
    const path = `${prefix}.${key}`;
    if (!sameValue(value, actual?.[key])) {
      errors.push(`config:${path}`);
    }
  }
}

// The file's build keys that say how the Images workflow builds the image.
// An image-sourced service is compared on its digest instead.
const IMAGE_BUILT_KEYS = new Set(["builder", "dockerfilePath"]);

// Both the service's configured image and its latest deployment's image must
// be the exact digest the lane tag pointed at. Fail closed: with no exact
// expected digest (the GHCR read failed or returned nothing) there is nothing
// to compare with, so the service is drift, never in sync.
function imageDrift(instance, imageContract, expectedImage, errors) {
  if (
    typeof expectedImage !== "string" ||
    !imageContract.pattern.test(expectedImage)
  ) {
    errors.push("image:expected:missing");
    return;
  }
  if (instance.source?.image !== expectedImage) {
    errors.push("image:configured");
  }
  if (instance.latestDeployment?.meta?.image !== expectedImage) {
    errors.push("image:deployed");
  }
}

function findEnvironment(status, environment) {
  return status?.environments?.edges
    ?.map((edge) => edge?.node)
    .find((candidate) => candidate?.name === environment);
}

export function checkRailwayConfigDrift({
  status,
  environment,
  configRef = "working-tree",
  readConfig = defaultConfigReader,
  expectedImages = {},
}) {
  validateEnvironment(environment);
  const liveEnvironment = findEnvironment(status, environment);
  if (!liveEnvironment) {
    throw new Error(`Railway status omitted the ${environment} environment.`);
  }

  const instances =
    liveEnvironment?.serviceInstances?.edges?.map((edge) => edge?.node) ?? [];
  const services = [];

  for (const contract of SERVICE_CONTRACTS[environment]) {
    const errors = [];
    const instance = instances.find(
      (candidate) => candidate?.serviceName === contract.name,
    );

    if (!instance) {
      services.push({
        service: contract.name,
        kind: contract.kind,
        status: "missing",
        result: "drift",
        errors: ["service:missing"],
      });
      continue;
    }

    const expected = readConfig(contract.configPath, configRef);
    // SLEEPING is the same successful deployment after Railway idled it
    // (scripts/railway-deployment-identity.mjs). It is accepted only for a
    // preview contract whose own file sets sleepApplication: true.
    const sleepAllowed =
      contract.sleepFromConfig === true &&
      expected.deploy?.sleepApplication === true;

    const deployment = instance.latestDeployment;
    const deploymentStatus = deployment?.status ?? "missing";
    if (!deployment) {
      errors.push("deployment:missing");
    } else if (
      deploymentStatus !== "SUCCESS" &&
      !(sleepAllowed && deploymentStatus === "SLEEPING")
    ) {
      errors.push(`deployment:status:${deploymentStatus}`);
    }

    const actualManifest = deployment?.meta?.serviceManifest;
    if (!actualManifest) {
      errors.push("config:serviceManifest:missing");
    } else {
      configDrift(
        expected.build ?? {},
        actualManifest.build,
        "build",
        errors,
        contract.image ? IMAGE_BUILT_KEYS : undefined,
      );
      configDrift(
        expected.deploy ?? {},
        actualManifest.deploy,
        "deploy",
        errors,
      );
    }
    if (contract.image) {
      imageDrift(
        instance,
        contract.image,
        expectedImages[contract.name],
        errors,
      );
    }

    if (contract.kind === "always-on") {
      const running = deployment?.instances?.filter(
        (candidate) => candidate?.status === "RUNNING",
      ).length;
      if (!running) errors.push("availability:no-running-instance");
      if (actualManifest?.deploy?.numReplicas !== 1) {
        errors.push("availability:numReplicas");
      }
      // Where sleep is allowed, config:deploy.sleepApplication above still
      // holds the deployment to the file's true.
      if (!sleepAllowed && actualManifest?.deploy?.sleepApplication !== false) {
        errors.push("availability:sleepApplication");
      }
    } else {
      if (instance.cronSchedule !== expected.deploy?.cronSchedule) {
        errors.push("cron:schedule");
      }
      if (actualManifest?.deploy?.restartPolicyType !== "NEVER") {
        errors.push("cron:restartPolicyType");
      }
    }

    services.push({
      service: contract.name,
      kind: contract.kind,
      status: deploymentStatus,
      result: errors.length === 0 ? "in-sync" : "drift",
      errors: [...new Set(errors)].sort(),
    });
  }

  return {
    schema_version: 1,
    environment,
    config_ref: configRef,
    result: services.every((service) => service.result === "in-sync")
      ? "in-sync"
      : "drift",
    services,
  };
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!["--environment", "--config-ref", "--report"].includes(arg)) {
      throw new Error(`unsupported argument: ${arg}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error(`${arg} requires a value.`);
    }
    args[arg.slice(2)] = value;
    index += 1;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  validateEnvironment(args.environment);

  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  const status = parseJson(raw, "Railway status");
  // An image contract names the variable that carries its expected digest.
  // Unset or empty, the service reports image:expected:missing.
  const expectedImages = Object.fromEntries(
    SERVICE_CONTRACTS[args.environment]
      .filter((contract) => contract.image)
      .map((contract) => [
        contract.name,
        process.env[contract.image.expectedEnv],
      ]),
  );
  const report = checkRailwayConfigDrift({
    status,
    environment: args.environment,
    configRef: args["config-ref"] ?? "working-tree",
    expectedImages,
  });
  const json = `${JSON.stringify(report, null, 2)}\n`;

  if (args.report) {
    writeFileSync(args.report, json, { encoding: "utf8", mode: 0o600 });
  }
  process.stdout.write(json);
  if (report.result !== "in-sync") process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    const message =
      error instanceof Error ? error.message : "Unknown drift-check failure.";
    console.error(`::error::${message}`);
    process.exitCode = 1;
  });
}
