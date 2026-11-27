#!/usr/bin/env node

/**
 * One-command answer to "is the promote chain green?".
 *
 * Reports, read-only:
 *   - lane branch positions (origin/main → preview → production) and gaps
 *   - per-service Railway deployment status AND identity (commit for
 *     github-sourced services, image digest for the pinned preview app)
 *   - the served env-manifest.json commit vs the lane SHA — the digest-pin
 *     staleness detector that needs no authorized-digest input
 *   - GitHub check-run conclusions on each lane tip
 *
 * Conclusions come from GitHub check-runs only: `depot ci status` reports
 * `finished` for both pass and fail, so it can never be the verdict source.
 * Only runs from the apps in .depot/check-run-apps.json count, and a list
 * that cannot be read or used leaves every lane's checks unread (a problem).
 *
 * Exit code 1 when anything is stale, failed, or unreadable — so it can gate.
 */

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

import {
  CHECK_RUN_APPS_FILE,
  CheckRunAppsError,
  isAcceptedApp,
  loadCheckRunApps,
  otherApps,
} from "./ci/check-run-apps.mjs";
import {
  describeNonRailwayOrigin,
  LANES,
  readLiveLanePayload,
} from "./railway-lane-check.mjs";

// required: absent is a failure. CI gate and DevSecOps run on every commit,
// so a lane tip without them has lost its release evidence. Images and
// Pre-deploy verify are path-filtered — absent is legitimate for a push that
// touches none of their paths, so only a non-success conclusion fails them.
const INTERESTING_CHECKS = [
  { name: "CI gate", required: true },
  { name: "Release readiness · DevSecOps", required: true },
  { name: "Images (Depot → GHCR)", required: false },
  { name: "Pre-deploy verify", required: false },
];

const LANE_APP_URLS = Object.freeze({
  preview: "https://preview.gogocash.co",
  production: "https://app.gogocash.co",
});

function edges(container) {
  const list = container?.edges;
  return Array.isArray(list)
    ? list.map((edge) => edge?.node).filter(Boolean)
    : [];
}

function shortDigest(imageRef) {
  const at = typeof imageRef === "string" ? imageRef.indexOf("@") : -1;
  return at === -1 ? null : imageRef.slice(at + 1, at + 20);
}

/**
 * Reporter, not validator: one row per expected service with whatever
 * status/identity Railway exposes. Unknown shapes become visible text
 * instead of thrown errors — a status command must render partial truth.
 */
export function summarizeLaneRows(payload, expected) {
  const services = edges(payload?.data?.project?.services);
  const instances = edges(payload?.data?.environment?.serviceInstances);
  const byId = new Map(instances.map((node) => [node.serviceId, node]));

  return expected.services.map((serviceName) => {
    const service = services.find((node) => node.name === serviceName);
    const instance = service ? byId.get(service.id) : undefined;
    if (!instance) {
      return { service: serviceName, status: "MISSING", identity: "-" };
    }
    const deployment = instance.latestDeployment ?? {};
    if (instance.source?.image) {
      // The 2026-08-12 failure mode: the configured pin and the digest a
      // deployment actually serves can diverge. Surface it per row.
      const configured = shortDigest(instance.source.image);
      const deployed = shortDigest(deployment.meta?.image);
      return {
        service: serviceName,
        status: deployment.status ?? "UNKNOWN",
        identity: deployed ?? "no image recorded",
        pinMismatch: configured !== deployed,
      };
    }
    return {
      service: serviceName,
      status: deployment.status ?? "UNKNOWN",
      identity:
        (deployment.meta?.commitHash ?? "").slice(0, 8) || "no commit recorded",
      pinMismatch: false,
    };
  });
}

/**
 * A lane can be wrong in both directions: behind its source (promote
 * pending), or AHEAD of it — a direct commit on the lane branch, which the
 * ff-only promote model forbids. behind==0 alone is not "up to date".
 */
export function describeLaneGap({ behind, ahead, source }) {
  const problems = [];
  if (behind > 0) problems.push(`${behind} behind ${source}`);
  if (ahead > 0) {
    problems.push(`${ahead} commit(s) not in ${source} (direct push?)`);
  }
  return {
    label: problems.length === 0 ? "up to date" : problems.join("; "),
    problems,
  };
}

/**
 * Each interesting check's state from every check run on a commit. Only runs
 * from `apps` (loadCheckRunApps) count. A name whose runs all came from other
 * apps reads "untrusted: ...", which no check accepts, so a fallback run that
 * failed is never taken for an absent optional check. Of the accepted runs,
 * the newest that is not success or skipped is reported, else the newest.
 */
export function checkConclusions(checkRuns, apps) {
  if (!Array.isArray(apps) || apps.length === 0) {
    throw new CheckRunAppsError("no accepted check-run app list");
  }
  const runs = Array.isArray(checkRuns) ? checkRuns : [];
  const stateOf = (run) => run.conclusion ?? run.status ?? "unknown";
  return INTERESTING_CHECKS.map(({ name, required }) => {
    const named = runs.filter(
      (run) => typeof run?.name === "string" && run.name.includes(name),
    );
    const matches = named
      .filter((run) => isAcceptedApp(run, apps))
      .sort((a, b) =>
        String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")),
      );
    const shown =
      matches.find((run) => !["success", "skipped"].includes(stateOf(run))) ??
      matches[0];
    let conclusion = "absent";
    if (shown) conclusion = stateOf(shown);
    else if (named.length > 0) conclusion = `untrusted: ${otherApps(named)}`;
    return { name, required, conclusion };
  });
}

/** A required check passes on success only; an optional one also when absent or skipped. */
export function isAcceptableConclusion({ required, conclusion }) {
  return (required ? ["success"] : ["success", "absent", "skipped"]).includes(
    conclusion,
  );
}

/**
 * env-manifest.json carries a >=12-hex commit prefix; comparing it to the
 * lane SHA is what exposes a stale digest pin (the #1734 failure mode:
 * production moved while preview's pinned app silently stayed put).
 * `served` ({url, headers}) lets a stale result say when Railway never
 * answered; origin is null unless the commit is stale AND not from Railway.
 */
export function manifestFreshness(manifest, laneSha, served) {
  const commit = manifest?.commit;
  if (typeof commit !== "string" || commit.length < 12) {
    return { commit: "unreadable", fresh: false, origin: null };
  }
  const fresh = laneSha.startsWith(commit);
  return {
    commit,
    fresh,
    origin: fresh
      ? null
      : describeNonRailwayOrigin(served?.url, served?.headers),
  };
}

function git(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    env: { ...scrubGitEnv(), GIT_TERMINAL_PROMPT: "0" },
  }).trim();
}

// filter=all and every page: a newer run of a name cannot hide an older one.
function githubCheckRuns(sha) {
  const output = execFileSync(
    "gh",
    [
      "api",
      "--paginate",
      "--slurp",
      `repos/mygogocash/gogocash-monorepo/commits/${sha}/check-runs?filter=all&per_page=100`,
    ],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  const pages = JSON.parse(output);
  if (
    !Array.isArray(pages) ||
    pages.length === 0 ||
    !pages.every((page) => Array.isArray(page?.check_runs))
  ) {
    throw new Error("check-runs unreadable");
  }
  const runs = pages.flatMap((page) => page.check_runs);
  if (runs.length !== pages[0].total_count) {
    throw new Error("check-runs incomplete");
  }
  return runs;
}

/**
 * One lane tip's check lines and problems. `readRuns(sha)` lists every check
 * run on the commit; the accepted apps come from `appsFile`, this checkout's
 * list. A list that cannot be read or used reads no check and is a problem.
 */
export function laneChecks(
  lane,
  sha,
  { readRuns = githubCheckRuns, appsFile = CHECK_RUN_APPS_FILE } = {},
) {
  const lines = [];
  const problems = [];
  try {
    const apps = loadCheckRunApps(appsFile);
    for (const check of checkConclusions(readRuns(sha), apps)) {
      lines.push(`     ${check.name.padEnd(30)} ${check.conclusion}`);
      if (!isAcceptableConclusion(check)) {
        problems.push(`${lane} check '${check.name}' is ${check.conclusion}`);
      }
    }
  } catch (error) {
    const why =
      error instanceof CheckRunAppsError ? error.message : "check-runs unreadable";
    lines.push(`     (${why})`);
    problems.push(`${lane} ${why}`);
  }
  return { lines, problems };
}

/** Manifest plus the response headers that show whether Railway served it. */
export async function fetchManifest(baseUrl, fetchImpl = fetch) {
  const url = `${baseUrl}/env-manifest.json`;
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return {
    manifest: await response.json(),
    served: { url, headers: response.headers },
  };
}

export async function main() {
  const problems = [];
  const say = (line) => process.stdout.write(`${line}\n`);

  git(["fetch", "--quiet", "--prune", "origin"]);
  const sha = {};
  for (const lane of ["main", "preview", "production"]) {
    sha[lane] = git(["rev-parse", `origin/${lane}`]);
  }

  say("== promote status ==");
  say(`main        ${sha.main.slice(0, 8)}`);
  for (const [lane, source] of [
    ["preview", "main"],
    ["production", "preview"],
  ]) {
    const [behind, ahead] = git([
      "rev-list",
      "--left-right",
      "--count",
      `origin/${source}...origin/${lane}`,
    ])
      .split(/\s+/)
      .map(Number);
    const gap = describeLaneGap({ behind, ahead, source });
    say(`${lane.padEnd(11)} ${sha[lane].slice(0, 8)}  ${gap.label}`);
    for (const problem of gap.problems) problems.push(`${lane}: ${problem}`);
  }

  for (const lane of ["preview", "production"]) {
    say(`\n-- ${lane} services`);
    try {
      const rows = summarizeLaneRows(
        readLiveLanePayload(LANES[lane]),
        LANES[lane],
      );
      for (const row of rows) {
        const mismatch = row.pinMismatch ? "  PIN≠DEPLOYED" : "";
        say(
          `   ${row.service.padEnd(24)} ${row.status.padEnd(10)} ${row.identity}${mismatch}`,
        );
        if (row.status !== "SUCCESS" && row.status !== "SKIPPED") {
          problems.push(`${lane}/${row.service} is ${row.status}`);
        }
        if (row.pinMismatch) {
          problems.push(
            `${lane}/${row.service} configured pin differs from the deployed image`,
          );
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "unreadable";
      say(`   (railway unreadable: ${message})`);
      problems.push(`${lane} services unreadable`);
    }

    try {
      const { manifest, served } = await fetchManifest(LANE_APP_URLS[lane]);
      const { commit, fresh, origin } = manifestFreshness(
        manifest,
        sha[lane],
        served,
      );
      say(
        `   app serves commit ${commit} ${fresh ? "(matches lane)" : "(STALE)"}`,
      );
      if (!fresh) {
        problems.push(
          `${lane} app serves ${commit}, lane is ${sha[lane].slice(0, 12)}` +
            (origin ? ` — ${origin}` : ""),
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "unreadable";
      say(`   app manifest unreadable: ${message}`);
      problems.push(`${lane} app manifest unreadable`);
    }

    say(`   checks @ ${sha[lane].slice(0, 8)}:`);
    const checks = laneChecks(lane, sha[lane]);
    for (const line of checks.lines) say(line);
    problems.push(...checks.problems);
  }

  say("");
  if (problems.length === 0) {
    say("ALL GREEN");
    return 0;
  }
  say("ATTENTION:");
  for (const problem of problems) say(`  - ${problem}`);
  return 1;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      const message =
        error instanceof Error ? error.message : "unknown failure";
      process.stderr.write(`[promote-status] FAILED: ${message}\n`);
      process.exitCode = 1;
    });
}
