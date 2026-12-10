import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  appendLines,
  failClosedMain,
  httpsUrl,
  requiredEnv,
  safeScalar,
} from "./common.mjs";

const ENVIRONMENTS = new Set(["preview", "production"]);
const PHASES = new Set(["build", "deploy", "acceptance", "incident"]);
const RAILWAY_STATUSES = new Set([
  "pending",
  "deploying",
  "success",
  "failed",
  "cancelled",
  "skipped",
]);
const ACCEPTANCE_STATUSES = new Set([
  "pending",
  "passed",
  "failed",
  "skipped",
]);

const TRUSTED_ORIGINS = {
  depotUrl: "https://depot.dev",
  githubUrl: "https://github.com",
  posthogUrl: "https://us.posthog.com",
  railwayUrl: "https://railway.com",
};

function optionalScalar(value, label, pattern) {
  if (value === undefined || value === null || value === "") return null;
  return safeScalar(value, label, pattern);
}

function optionalTrustedUrl(value, field) {
  if (value === undefined || value === null || value === "") return null;
  return httpsUrl(value, field, TRUSTED_ORIGINS[field]);
}

function oneOf(value, label, allowed) {
  const normalized = safeScalar(value, label, /^[a-z-]{1,32}$/);
  if (!allowed.has(normalized)) {
    throw new Error(`${label} is not supported.`);
  }
  return normalized;
}

export function buildReleaseEnvelope(input) {
  const environment = oneOf(
    input.environment,
    "release environment",
    ENVIRONMENTS,
  );
  const phase = oneOf(input.phase, "release phase", PHASES);
  const commitSha = safeScalar(
    input.commitSha,
    "commit SHA",
    /^[0-9a-f]{40}$/,
  );
  const service = safeScalar(
    input.service,
    "service",
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/,
  );
  const repository = safeScalar(
    input.repository,
    "repository",
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/,
  );
  const pullRequest = optionalScalar(
    input.pullRequest,
    "pull request",
    /^[1-9][0-9]{0,9}$/,
  );
  const imageDigest = optionalScalar(
    input.imageDigest,
    "image digest",
    /^sha256:[0-9a-f]{64}$/,
  );
  const railwayStatus =
    input.railwayStatus === undefined ||
    input.railwayStatus === null ||
    input.railwayStatus === ""
      ? null
      : oneOf(input.railwayStatus, "Railway status", RAILWAY_STATUSES);
  const cloudflareStatus =
    input.cloudflareStatus === undefined ||
    input.cloudflareStatus === null ||
    input.cloudflareStatus === ""
      ? null
      : oneOf(input.cloudflareStatus, "Cloudflare status", RAILWAY_STATUSES);
  const acceptanceStatus =
    input.acceptanceStatus === undefined ||
    input.acceptanceStatus === null ||
    input.acceptanceStatus === ""
      ? null
      : oneOf(
          input.acceptanceStatus,
          "acceptance status",
          ACCEPTANCE_STATUSES,
        );

  const envelope = {
    schema_version: 1,
    dedupe_key: `${environment}:${commitSha}`,
    phase,
    environment,
    service,
    repository,
    pull_request: pullRequest === null ? null : Number(pullRequest),
    commit_sha: commitSha,
    depot: {
      run_id: optionalScalar(
        input.depotRunId,
        "Depot run ID",
        /^[A-Za-z0-9_-]{1,128}$/,
      ),
      url: optionalTrustedUrl(input.depotUrl, "depotUrl"),
    },
    image: {
      digest: imageDigest,
    },
    railway: {
      deployment_id: optionalScalar(
        input.railwayDeploymentId,
        "Railway deployment ID",
        /^[A-Za-z0-9-]{1,128}$/,
      ),
      status: railwayStatus,
      url: optionalTrustedUrl(input.railwayUrl, "railwayUrl"),
    },
    cloudflare: {
      deployment_id: optionalScalar(
        input.cloudflareDeploymentId,
        "Cloudflare deployment ID",
        /^[A-Za-z0-9._-]{1,128}$/,
      ),
      status: cloudflareStatus,
    },
    acceptance: {
      status: acceptanceStatus,
    },
    posthog: {
      url: optionalTrustedUrl(input.posthogUrl, "posthogUrl"),
    },
    rollback_target: optionalScalar(
      input.rollbackTarget,
      "rollback target",
      /^(?:sha256:[0-9a-f]{64}|[0-9a-f]{40})$/,
    ),
    github_url: optionalTrustedUrl(input.githubUrl, "githubUrl"),
  };
  const hasSuccessfulRailway = Boolean(
    envelope.railway.deployment_id && envelope.railway.status === "success",
  );
  const hasSuccessfulCloudflare = Boolean(
    envelope.cloudflare.deployment_id &&
      envelope.cloudflare.status === "success",
  );
  if (
    phase === "acceptance" &&
    acceptanceStatus === "passed" &&
    !hasSuccessfulRailway &&
    !hasSuccessfulCloudflare
  ) {
    throw new Error(
      "passed acceptance requires an exact successful Cloudflare or Railway deployment.",
    );
  }
  return envelope;
}

export function renderReleaseSummary(envelope) {
  const lines = [
    `### GoGoCash ${envelope.phase}: ${envelope.environment}/${envelope.service}`,
    "",
    `- Commit: \`${envelope.commit_sha}\``,
    `- Correlation key: \`${envelope.dedupe_key}\``,
  ];
  if (envelope.pull_request !== null) {
    lines.push(`- Pull request: #${envelope.pull_request}`);
  }
  if (envelope.depot.run_id) {
    lines.push(`- Depot run: \`${envelope.depot.run_id}\``);
  }
  if (envelope.image.digest) {
    lines.push(`- Image digest: \`${envelope.image.digest}\``);
  }
  if (envelope.railway.deployment_id) {
    lines.push(
      `- Railway: \`${envelope.railway.deployment_id}\` (${envelope.railway.status ?? "pending"})`,
    );
  }
  if (envelope.cloudflare.deployment_id) {
    lines.push(
      `- Cloudflare: \`${envelope.cloudflare.deployment_id}\` (${envelope.cloudflare.status ?? "pending"})`,
    );
  }
  if (envelope.acceptance.status) {
    lines.push(`- Acceptance: **${envelope.acceptance.status}**`);
  }
  if (envelope.rollback_target) {
    lines.push(`- Rollback: \`${envelope.rollback_target}\``);
  }
  const links = [
    ["GitHub", envelope.github_url],
    ["Depot", envelope.depot.url],
    ["Railway", envelope.railway.url],
    ["PostHog", envelope.posthog.url],
  ].filter(([, url]) => url);
  if (links.length > 0) {
    lines.push(
      `- Evidence: ${links.map(([label, url]) => `[${label}](${url})`).join(" · ")}`,
    );
  }
  return lines;
}

function fromEnvironment() {
  return buildReleaseEnvelope({
    phase: requiredEnv("RELEASE_PHASE"),
    environment: requiredEnv("RELEASE_ENVIRONMENT"),
    service: requiredEnv("RELEASE_SERVICE"),
    repository: requiredEnv("GITHUB_REPOSITORY"),
    pullRequest: process.env.RELEASE_PR,
    commitSha: requiredEnv("RELEASE_COMMIT_SHA"),
    depotRunId: process.env.DEPOT_RUN_ID,
    depotUrl: process.env.DEPOT_RUN_URL,
    imageDigest: process.env.IMAGE_DIGEST,
    railwayDeploymentId: process.env.RAILWAY_DEPLOYMENT_ID,
    railwayStatus: process.env.RAILWAY_DEPLOYMENT_STATUS,
    railwayUrl: process.env.RAILWAY_DEPLOYMENT_URL,
    cloudflareDeploymentId: process.env.CLOUDFLARE_DEPLOYMENT_ID,
    cloudflareStatus: process.env.CLOUDFLARE_DEPLOYMENT_STATUS,
    acceptanceStatus: process.env.ACCEPTANCE_STATUS,
    posthogUrl: process.env.POSTHOG_RELEASE_URL,
    rollbackTarget: process.env.ROLLBACK_TARGET,
    githubUrl: process.env.GITHUB_RELEASE_URL,
  });
}

function main() {
  const envelope = fromEnvironment();
  const json = `${JSON.stringify(envelope, null, 2)}\n`;
  if (process.env.RELEASE_ENVELOPE_PATH) {
    writeFileSync(requiredEnv("RELEASE_ENVELOPE_PATH"), json, {
      encoding: "utf8",
      mode: 0o600,
    });
  }
  if (process.env.SLACK_MESSAGE_PATH) {
    writeFileSync(
      requiredEnv("SLACK_MESSAGE_PATH"),
      `${renderReleaseSummary(envelope).join("\n")}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendLines(
      requiredEnv("GITHUB_STEP_SUMMARY"),
      renderReleaseSummary(envelope),
    );
  }
  if (
    !process.env.RELEASE_ENVELOPE_PATH &&
    !process.env.SLACK_MESSAGE_PATH &&
    !process.env.GITHUB_STEP_SUMMARY
  ) {
    process.stdout.write(json);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  failClosedMain(main);
}
