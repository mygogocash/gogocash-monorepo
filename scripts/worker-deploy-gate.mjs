#!/usr/bin/env node

/**
 * Customer-web Worker deploy gate (#6450 Part 1).
 *
 * - `--pre-deploy`: runs @gogocash/customer-web-worker typecheck + parity tests
 *   and fails closed (non-zero exit) if any check fails.
 * - `--verify-live`: fetches the live origin and verifies `x-gogocash-worker-commit`
 *   (and `/env-manifest.json` commit if present) matches `expectedCommit`, failing
 *   closed on missing/mismatched versions and reporting origin diagnostic headers.
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const WORKER_COMMIT_HEADER = "x-gogocash-worker-commit";
const WORKER_COMMIT_RE = /^[0-9a-fA-F._-]{7,64}$/;

const DIAGNOSTIC_HEADERS = [
  "cf-ray",
  "cf-cache-status",
  "x-railway-request-id",
  "server",
  WORKER_COMMIT_HEADER,
  "cache-control",
  "content-type",
];

const DEFAULT_REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

function defaultRunner(command, args, options) {
  return spawnSync(command, args, {
    cwd: options?.cwd ?? DEFAULT_REPO_ROOT,
    encoding: "utf8",
  });
}

function summarizeOutput(result) {
  const text = [result?.stderr, result?.stdout]
    .filter((chunk) => typeof chunk === "string" && chunk.trim().length > 0)
    .join("\n")
    .trim();
  if (!text) return "";
  return text.length > 600 ? `${text.slice(0, 600)}...` : text;
}

/**
 * Run @gogocash/customer-web-worker typecheck and parity test suite before deploy.
 * Throws and fails closed if either command exits non-zero.
 */
export function runWorkerPreDeployGate({
  cwd = DEFAULT_REPO_ROOT,
  runner = defaultRunner,
} = {}) {
  const steps = [
    {
      name: "typecheck",
      args: ["run", "typecheck", "-w", "@gogocash/customer-web-worker"],
    },
    {
      name: "test",
      args: ["run", "test", "-w", "@gogocash/customer-web-worker"],
    },
  ];

  for (const step of steps) {
    const result = runner("npm", step.args, { cwd });
    if (result?.error || result?.status !== 0) {
      const detail = result?.error?.message ?? summarizeOutput(result);
      throw new Error(
        `Worker pre-deploy gate failed during ${step.name} (exit ${String(result?.status ?? "error")})${detail ? `: ${detail}` : ""}`,
      );
    }
  }

  return {
    ok: true,
    checks: steps.map((step) => step.name),
  };
}

function validateExpectedCommit(expectedCommit) {
  if (
    typeof expectedCommit !== "string" ||
    !WORKER_COMMIT_RE.test(expectedCommit)
  ) {
    throw new Error("Invalid expected commit: must match [0-9a-fA-F._-]{7,64}");
  }
  return expectedCommit;
}

function validateOriginUrl(originUrl) {
  if (typeof originUrl !== "string" || originUrl.length === 0) {
    throw new Error("Invalid origin URL: empty value");
  }
  let parsed;
  try {
    parsed = new URL(originUrl);
  } catch {
    throw new Error("Invalid origin URL: malformed URL");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Invalid origin URL: protocol must be http or https");
  }
  return parsed.origin;
}

function collectOriginHeaders(headers) {
  const collected = {};
  for (const name of DIAGNOSTIC_HEADERS) {
    const value = headers.get(name);
    if (value !== null) {
      collected[name] = value;
    }
  }
  return collected;
}

/**
 * Verify a live origin serves the expected Worker commit header (and env-manifest.json
 * commit when present). Fails closed when missing, malformed, or stale.
 */
export async function verifyWorkerLiveVersion({
  originUrl,
  expectedCommit,
  fetchImpl = fetch,
} = {}) {
  const commit = validateExpectedCommit(expectedCommit);
  const baseOrigin = validateOriginUrl(originUrl);

  const rootResponse = await fetchImpl(`${baseOrigin}/`);
  if (rootResponse.status >= 500) {
    throw new Error(
      `Live origin check failed: GET / returned HTTP ${rootResponse.status}`,
    );
  }

  const workerCommit = rootResponse.headers.get(WORKER_COMMIT_HEADER);
  if (!workerCommit) {
    throw new Error(
      `Missing ${WORKER_COMMIT_HEADER} response header from ${baseOrigin}/`,
    );
  }
  if (workerCommit !== commit) {
    throw new Error(
      `Worker commit mismatch on ${baseOrigin}/: expected ${commit}, got ${workerCommit}`,
    );
  }

  let manifestCommit = null;
  const manifestResponse = await fetchImpl(`${baseOrigin}/env-manifest.json`);
  if (manifestResponse.status !== 404) {
    if (!manifestResponse.ok) {
      throw new Error(
        `Live env-manifest.json check failed with HTTP ${manifestResponse.status}`,
      );
    }
    const contentType = manifestResponse.headers.get("content-type") ?? "";
    if (!/\bapplication\/json\b|\+json\b/i.test(contentType)) {
      throw new Error(
        `Live env-manifest.json returned non-JSON content-type: ${contentType || "missing"}`,
      );
    }
    let manifest;
    try {
      manifest = await manifestResponse.json();
    } catch {
      throw new Error("Live env-manifest.json returned invalid JSON");
    }
    const foundCommit =
      manifest && typeof manifest.commit === "string" ? manifest.commit : null;
    const matchesCommit =
      foundCommit !== null &&
      (foundCommit === commit ||
        (commit.length >= 12 && foundCommit === commit.slice(0, 12)));
    if (!matchesCommit) {
      throw new Error(
        `env-manifest.json commit mismatch on ${baseOrigin}: expected ${commit} (or 12-char prefix), got ${foundCommit ?? "missing"}`,
      );
    }
    manifestCommit = foundCommit;
  }

  return {
    ok: true,
    originUrl: baseOrigin,
    expectedCommit: commit,
    workerCommit,
    manifestCommit,
    originHeaders: collectOriginHeaders(rootResponse.headers),
  };
}

export function parseCliArgs(argv) {
  const options = {
    preDeploy: false,
    verifyLive: false,
    originUrl: undefined,
    expectedCommit: undefined,
    cwd: undefined,
  };

  function readNextValue(flag, index) {
    const val = argv[index];
    if (typeof val !== "string" || val.length === 0 || val.startsWith("--")) {
      throw new Error(`Missing value for CLI flag: ${flag}`);
    }
    return val;
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--pre-deploy") {
      options.preDeploy = true;
    } else if (arg === "--verify-live") {
      options.verifyLive = true;
    } else if (arg === "--origin") {
      options.originUrl = readNextValue(arg, ++i);
    } else if (arg === "--expected-commit") {
      options.expectedCommit = readNextValue(arg, ++i);
    } else if (arg === "--cwd") {
      options.cwd = readNextValue(arg, ++i);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return options;
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  if (!cli.preDeploy && !cli.verifyLive) {
    throw new Error(
      "Specify at least one mode: --pre-deploy and/or --verify-live",
    );
  }

  const report = {};
  if (cli.preDeploy) {
    report.preDeploy = runWorkerPreDeployGate({
      cwd: cli.cwd ?? DEFAULT_REPO_ROOT,
    });
  }
  if (cli.verifyLive) {
    report.verifyLive = await verifyWorkerLiveVersion({
      originUrl: cli.originUrl ?? process.env.WORKER_ORIGIN_URL,
      expectedCommit:
        cli.expectedCommit ??
        process.env.EXPECTED_COMMIT ??
        process.env.GITHUB_SHA,
    });
  }

  console.log(JSON.stringify(report, null, 2));
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
