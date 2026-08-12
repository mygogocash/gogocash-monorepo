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
 *
 * Exit code 1 when anything is stale, failed, or unreadable — so it can gate.
 */

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

import { LANES, readLiveLanePayload } from "./railway-lane-check.mjs";

const INTERESTING_CHECKS = [
  "CI gate",
  "Release readiness · DevSecOps",
  "Images (Depot → GHCR)",
  "Pre-deploy verify",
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
    const identity = instance.source?.image
      ? (shortDigest(deployment.meta?.image) ?? "no image recorded")
      : ((deployment.meta?.commitHash ?? "").slice(0, 8) ||
        "no commit recorded");
    return {
      service: serviceName,
      status: deployment.status ?? "UNKNOWN",
      identity,
    };
  });
}

/** Pick the newest run per interesting check name from a check-runs payload. */
export function checkConclusions(checkRuns) {
  const runs = Array.isArray(checkRuns) ? checkRuns : [];
  return INTERESTING_CHECKS.map((wanted) => {
    const matches = runs
      .filter(
        (run) => typeof run?.name === "string" && run.name.includes(wanted),
      )
      .sort((a, b) =>
        String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")),
      );
    const newest = matches[0];
    return {
      name: wanted,
      conclusion: newest
        ? (newest.conclusion ?? newest.status ?? "unknown")
        : "absent",
    };
  });
}

/**
 * env-manifest.json carries a >=12-hex commit prefix; comparing it to the
 * lane SHA is what exposes a stale digest pin (the #1734 failure mode:
 * production moved while preview's pinned app silently stayed put).
 */
export function manifestFreshness(manifest, laneSha) {
  const commit = manifest?.commit;
  if (typeof commit !== "string" || commit.length < 12) {
    return { commit: "unreadable", fresh: false };
  }
  return { commit, fresh: laneSha.startsWith(commit) };
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function githubCheckRuns(sha) {
  const output = execFileSync(
    "gh",
    [
      "api",
      `repos/mygogocash/gogocash-monorepo/commits/${sha}/check-runs?filter=latest&per_page=100`,
    ],
    { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
  );
  return JSON.parse(output).check_runs ?? [];
}

async function fetchManifest(baseUrl) {
  const response = await fetch(`${baseUrl}/env-manifest.json`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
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
    const behind = git([
      "rev-list",
      "--count",
      `origin/${lane}..origin/${source}`,
    ]);
    const gap = behind === "0" ? "up to date" : `${behind} behind ${source}`;
    say(`${lane.padEnd(11)} ${sha[lane].slice(0, 8)}  ${gap}`);
    if (behind !== "0") problems.push(`${lane} is ${behind} behind ${source}`);
  }

  for (const lane of ["preview", "production"]) {
    say(`\n-- ${lane} services`);
    try {
      const rows = summarizeLaneRows(
        readLiveLanePayload(LANES[lane]),
        LANES[lane],
      );
      for (const row of rows) {
        say(
          `   ${row.service.padEnd(24)} ${row.status.padEnd(10)} ${row.identity}`,
        );
        if (row.status !== "SUCCESS" && row.status !== "SKIPPED") {
          problems.push(`${lane}/${row.service} is ${row.status}`);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "unreadable";
      say(`   (railway unreadable: ${message})`);
      problems.push(`${lane} services unreadable`);
    }

    try {
      const { commit, fresh } = manifestFreshness(
        await fetchManifest(LANE_APP_URLS[lane]),
        sha[lane],
      );
      say(
        `   app serves commit ${commit} ${fresh ? "(matches lane)" : "(STALE)"}`,
      );
      if (!fresh) {
        problems.push(
          `${lane} app serves ${commit}, lane is ${sha[lane].slice(0, 12)}`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "unreadable";
      say(`   app manifest unreadable: ${message}`);
      problems.push(`${lane} app manifest unreadable`);
    }

    say(`   checks @ ${sha[lane].slice(0, 8)}:`);
    try {
      for (const check of checkConclusions(githubCheckRuns(sha[lane]))) {
        say(`     ${check.name.padEnd(30)} ${check.conclusion}`);
        if (!["success", "absent", "skipped"].includes(check.conclusion)) {
          problems.push(`${lane} check '${check.name}' is ${check.conclusion}`);
        }
      }
    } catch {
      say("     (check-runs unreadable)");
      problems.push(`${lane} check-runs unreadable`);
    }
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
