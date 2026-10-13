#!/usr/bin/env node

/**
 * One-command answer to "is the promote chain green?".
 *
 * Reports, read-only:
 *   - lane branch positions (origin/main → preview → production) and gaps
 *   - per-service Railway deployment status AND identity (commit for
 *     github-sourced services, image digest for the pinned preview app)
 *   - the served env-manifest.json commit vs the lane SHA — the digest-pin
 *     staleness detector that needs no authorized-digest input. Preview is
 *     read on Railway's own domain (the pin) and on the public host (the
 *     Cloudflare Worker), each reported separately.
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
import { RAILWAY_APP_DOMAIN } from "./railway-repin-preview-app.mjs";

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

// Where each lane's served bundle is observed (changed 2026-10-13). Since the
// 2026-10-10 Cloudflare cutover, preview.gogocash.co is the Worker
// gogocash-app-web-preview, uploaded separately from Railway. Reading only the
// public host reported the Worker's commit as if it were the digest pin. So
// preview is observed twice: the Railway service's own domain (the pin, which
// the repin script verifies the same way) and the public host (the Worker).
// Production is not on Cloudflare, so its public host is still the app.
export const LANE_APP_PROBES = Object.freeze({
  preview: Object.freeze([
    Object.freeze({ kind: "railway", url: `https://${RAILWAY_APP_DOMAIN}` }),
    Object.freeze({ kind: "worker", url: "https://preview.gogocash.co" }),
  ]),
  production: Object.freeze([
    Object.freeze({ kind: "app", url: "https://app.gogocash.co" }),
  ]),
});

const PROBE_LABELS = Object.freeze({
  railway: "railway app",
  worker: "public worker",
  app: "app",
});

/** The ATTENTION line for a probe whose served commit is not the lane SHA. */
export function staleAppProblem(lane, kind, commit, laneSha) {
  const expected = laneSha.slice(0, 12);
  if (kind === "railway") {
    return `${lane} Railway app serves ${commit}, lane is ${expected} (stale digest pin)`;
  }
  if (kind === "worker") {
    return `${lane} public host (Cloudflare Worker gogocash-app-web-preview) serves ${commit}, lane is ${expected}: upload the scanned bytes (owner go)`;
  }
  return `${lane} app serves ${commit}, lane is ${expected}`;
}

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

/** Pick the newest run per interesting check name from a check-runs payload. */
export function checkConclusions(checkRuns) {
  const runs = Array.isArray(checkRuns) ? checkRuns : [];
  return INTERESTING_CHECKS.map(({ name, required }) => {
    const matches = runs
      .filter((run) => typeof run?.name === "string" && run.name.includes(name))
      .sort((a, b) =>
        String(b.started_at ?? "").localeCompare(String(a.started_at ?? "")),
      );
    const newest = matches[0];
    return {
      name,
      required,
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

    for (const probe of LANE_APP_PROBES[lane]) {
      const label = PROBE_LABELS[probe.kind];
      try {
        const { commit, fresh } = manifestFreshness(
          await fetchManifest(probe.url),
          sha[lane],
        );
        say(
          `   ${label} serves commit ${commit} ${fresh ? "(matches lane)" : "(STALE)"}`,
        );
        if (!fresh) {
          problems.push(staleAppProblem(lane, probe.kind, commit, sha[lane]));
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "unreadable";
        say(`   ${label} manifest unreadable: ${message}`);
        problems.push(`${lane} ${label} manifest unreadable`);
      }
    }

    say(`   checks @ ${sha[lane].slice(0, 8)}:`);
    try {
      for (const check of checkConclusions(githubCheckRuns(sha[lane]))) {
        say(`     ${check.name.padEnd(30)} ${check.conclusion}`);
        const acceptable = check.required
          ? ["success"]
          : ["success", "absent", "skipped"];
        if (!acceptable.includes(check.conclusion)) {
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
