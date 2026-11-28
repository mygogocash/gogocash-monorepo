import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { loadCheckRunApps } from "./ci/check-run-apps.mjs";
import {
  checkConclusions,
  describeLaneGap,
  fetchManifest,
  isAcceptableConclusion,
  laneChecks,
  manifestFreshness,
  summarizeLaneRows,
} from "./promote-status.mjs";
import { LANES } from "./railway-lane-check.mjs";

// The repository's accepted app list, and check runs as GitHub lists them:
// from Depot Checks (on the list) unless a test names another app.
const APPS = loadCheckRunApps();
const DEPOT_CHECKS = { id: 4964980, slug: "depot-checks" };
const DEPOT_CODE_ACCESS = { id: 219785, slug: "depot-code-access" };
const checkRun = (name, conclusion, startedAt, app = DEPOT_CHECKS) => ({
  name,
  status: conclusion ? "completed" : "in_progress",
  conclusion,
  started_at: startedAt,
  app,
});
const conclusionOf = (conclusions, name) =>
  conclusions.find((check) => check.name === name);

const digest =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const imageRef = `ghcr.io/mygogocash/gogocash-app-web@${digest}`;
const releaseSha = "6fce6af58812c1d044b604a9bf8289d88dfc2f09";

function previewPayload() {
  return {
    data: {
      project: {
        services: {
          edges: [
            { node: { id: "app-id", name: "gogocash-app-preview" } },
            { node: { id: "admin-id", name: "gogocash-admin-preview" } },
            { node: { id: "api-id", name: "gogocash-api-preview" } },
          ],
        },
      },
      environment: {
        serviceInstances: {
          edges: [
            {
              node: {
                serviceId: "app-id",
                source: { image: imageRef, repo: null },
                latestDeployment: {
                  id: "dep-app",
                  status: "SUCCESS",
                  meta: { image: imageRef },
                },
              },
            },
            {
              node: {
                serviceId: "api-id",
                source: { image: null, repo: "mygogocash/gogocash-monorepo" },
                latestDeployment: {
                  id: "dep-api",
                  status: "BUILDING",
                  meta: { commitHash: releaseSha },
                },
              },
            },
          ],
        },
      },
    },
  };
}

test("lane rows report digest identity for the pinned app", () => {
  const rows = summarizeLaneRows(previewPayload(), LANES.preview);
  const app = rows.find((row) => row.service === "gogocash-app-preview");
  assert.equal(app.status, "SUCCESS");
  assert.ok(app.identity.startsWith("sha256:aaaa"));
});

test("lane rows report commit identity for github-sourced services", () => {
  const rows = summarizeLaneRows(previewPayload(), LANES.preview);
  const api = rows.find((row) => row.service === "gogocash-api-preview");
  assert.equal(api.status, "BUILDING");
  assert.equal(api.identity, releaseSha.slice(0, 8));
});

test("lane rows surface a missing service instead of throwing", () => {
  const rows = summarizeLaneRows(previewPayload(), LANES.preview);
  const admin = rows.find((row) => row.service === "gogocash-admin-preview");
  assert.equal(admin.status, "MISSING");
});

test("check conclusions report the newest run when every accepted run passed", () => {
  const conclusions = checkConclusions(
    [
      checkRun("Images (Depot → GHCR) / build", "skipped", "2026-08-12T07:00:00Z"),
      checkRun("Images (Depot → GHCR) / build", "success", "2026-08-12T08:00:00Z"),
      checkRun("CI / CI gate", "success", "2026-08-12T07:00:00Z"),
    ],
    APPS,
  );
  assert.equal(conclusionOf(conclusions, "Images (Depot → GHCR)").conclusion, "success");
  assert.equal(conclusionOf(conclusions, "CI gate").conclusion, "success");
});

// 26 Nov 2026: every run on the commit is read (filter=all), so a newer run
// that passed cannot hide an older one that failed or never finished.
test("check conclusions report an older accepted run that failed or never finished, though a newer one passed", () => {
  for (const [older, want] of [
    ["failure", "failure"],
    [null, "in_progress"],
  ]) {
    const conclusions = checkConclusions(
      [
        checkRun("CI / CI gate", older, "2026-08-12T07:00:00Z"),
        checkRun("CI / CI gate", "success", "2026-08-12T08:00:00Z"),
      ],
      APPS,
    );
    assert.equal(conclusionOf(conclusions, "CI gate").conclusion, want);
  }
});

// A pull request job's token writes check runs as Depot Code Access (219785):
// only the apps in .depot/check-run-apps.json count.
test("check conclusions count a run only from an accepted app; runs from 219785 or another app alone read untrusted, which no check accepts", () => {
  const conclusions = checkConclusions(
    [
      checkRun("CI / CI gate", "success", "2026-08-12T08:00:00Z", DEPOT_CODE_ACCESS),
      checkRun("Pre-deploy verify / verify", "failure", "2026-08-12T08:00:00Z", DEPOT_CODE_ACCESS),
      checkRun("DevSecOps / Release readiness · DevSecOps", "success", "2026-08-12T08:00:00Z", { id: 15368 }),
      checkRun("Images (Depot → GHCR) / build", "success", "2026-08-12T08:00:00Z", null),
    ],
    APPS,
  );
  const gate = conclusionOf(conclusions, "CI gate");
  assert.equal(
    gate.conclusion,
    "untrusted: only from app 219785, not on the accepted list (219785 is Depot Code Access: a fallback or a forgery)",
  );
  assert.equal(isAcceptableConclusion(gate), false);
  // An optional check that ran only as another app is not "absent": a
  // fallback run that failed must not read green.
  const verify = conclusionOf(conclusions, "Pre-deploy verify");
  assert.match(verify.conclusion, /^untrusted: only from app 219785/);
  assert.equal(verify.required, false);
  assert.equal(isAcceptableConclusion(verify), false);
  assert.equal(isAcceptableConclusion({ ...verify, conclusion: "absent" }), true);
  assert.match(conclusionOf(conclusions, "Release readiness · DevSecOps").conclusion, /^untrusted: only from app 15368/);
  assert.match(conclusionOf(conclusions, "Images (Depot → GHCR)").conclusion, /^untrusted: only from app none/);
  // Another app's run beside an accepted one is ignored either way.
  const mixed = checkConclusions(
    [
      checkRun("CI / CI gate", "success", "2026-08-12T07:00:00Z"),
      checkRun("CI / CI gate", "failure", "2026-08-12T08:00:00Z", DEPOT_CODE_ACCESS),
    ],
    APPS,
  );
  assert.equal(conclusionOf(mixed, "CI gate").conclusion, "success");
});

test("check conclusions refuse without an accepted app list", () => {
  const runs = [checkRun("CI / CI gate", "success", "2026-08-12T08:00:00Z", DEPOT_CODE_ACCESS)];
  for (const apps of [undefined, null, []]) {
    assert.throws(() => checkConclusions(runs, apps), /no accepted check-run app list/);
  }
});

test("lane checks read no check when the accepted app list is missing, unreadable, empty or names 219785, though every run passed as 219785", () => {
  const dir = mkdtempSync(join(tmpdir(), "promote-status-list-"));
  try {
    const runs = ["CI / CI gate", "DevSecOps / Release readiness · DevSecOps"].map(
      (name) => checkRun(name, "success", "2026-08-12T08:00:00Z", DEPOT_CODE_ACCESS),
    );
    for (const [label, list] of [
      ["missing", null],
      ["empty", '{"acceptedCheckApps": []}'],
      ["not-json", "{"],
      ["names-219785", '{"acceptedCheckApps": [219785]}'],
    ]) {
      const appsFile = join(dir, `${label}.json`);
      if (list !== null) writeFileSync(appsFile, list);
      const { lines, problems } = laneChecks("preview", "a".repeat(40), {
        readRuns: () => runs,
        appsFile,
      });
      assert.equal(problems.length, 1, `${label}: ${problems}`);
      assert.match(problems[0], /^preview the accepted check-run app list/, label);
      assert.doesNotMatch(lines.join("\n"), /success/, label);
    }
    // The repository's list: the same runs read untrusted; Depot Checks runs that passed are green.
    const untrusted = laneChecks("preview", "a".repeat(40), { readRuns: () => runs });
    assert.ok(
      untrusted.problems.includes(
        "preview check 'CI gate' is untrusted: only from app 219785, not on the accepted list (219785 is Depot Code Access: a fallback or a forgery)",
      ),
      untrusted.problems.join("\n"),
    );
    const green = laneChecks("production", "b".repeat(40), {
      readRuns: () => runs.map((run) => ({ ...run, app: DEPOT_CHECKS })),
    });
    assert.deepEqual(green.problems, []);
    const unreadable = laneChecks("preview", "a".repeat(40), {
      readRuns: () => {
        throw new Error("gh failed");
      },
    });
    assert.deepEqual(unreadable.problems, ["preview check-runs unreadable"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("check conclusions mark checks that never ran as absent", () => {
  const conclusions = checkConclusions([], APPS);
  for (const check of conclusions) {
    assert.equal(check.conclusion, "absent");
  }
});

test("a pinned app whose deployment serves a different digest is flagged", () => {
  // The 2026-08-12 incident shape: pin says one digest, the running
  // deployment carries another. Status must not render this as healthy.
  const payload = previewPayload();
  payload.data.environment.serviceInstances.edges[0].node.latestDeployment.meta.image =
    "ghcr.io/mygogocash/gogocash-app-web@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const rows = summarizeLaneRows(payload, LANES.preview);
  const app = rows.find((row) => row.service === "gogocash-app-preview");
  assert.equal(app.pinMismatch, true);
});

test("a pinned app serving its configured digest is not flagged", () => {
  const rows = summarizeLaneRows(previewPayload(), LANES.preview);
  const app = rows.find((row) => row.service === "gogocash-app-preview");
  assert.equal(app.pinMismatch, false);
});

test("an absent REQUIRED check is not treated as green", () => {
  const conclusions = checkConclusions([], APPS);
  assert.equal(isAcceptableConclusion(conclusionOf(conclusions, "CI gate")), false);
  const gate = conclusions.find((check) => check.name === "CI gate");
  const readiness = conclusions.find(
    (check) => check.name === "Release readiness · DevSecOps",
  );
  assert.equal(gate.required, true);
  assert.equal(readiness.required, true);
  // Path-filtered workflows may legitimately never run on a commit.
  const images = conclusions.find((check) =>
    check.name.startsWith("Images"),
  );
  assert.equal(images.required, false);
});

test("lane gap: behind the source is a problem", () => {
  const gap = describeLaneGap({ behind: 3, ahead: 0, source: "main" });
  assert.equal(gap.problems.length, 1);
  assert.match(gap.label, /3 behind main/);
});

test("lane gap: ahead of the source is a problem, not up to date", () => {
  // A direct commit on a lane branch breaks the ff-only promote model even
  // though the lane is zero commits behind its source.
  const gap = describeLaneGap({ behind: 0, ahead: 2, source: "main" });
  assert.equal(gap.problems.length, 1);
  assert.match(gap.label, /not in main/);
});

test("lane gap: identical refs are up to date", () => {
  const gap = describeLaneGap({ behind: 0, ahead: 0, source: "main" });
  assert.deepEqual(gap.problems, []);
  assert.equal(gap.label, "up to date");
});

test("manifest freshness matches the lane SHA prefix", () => {
  const result = manifestFreshness(
    { commit: releaseSha.slice(0, 12) },
    releaseSha,
  );
  assert.equal(result.fresh, true);
});

test("manifest freshness flags a stale served commit", () => {
  const result = manifestFreshness({ commit: "0ee36157989b" }, releaseSha);
  assert.equal(result.fresh, false);
});

test("manifest freshness flags an unreadable manifest", () => {
  const result = manifestFreshness({}, releaseSha);
  assert.equal(result.fresh, false);
  assert.equal(result.commit, "unreadable");
});

// The 2026-10-16 incident shape: a Cloudflare Worker route on
// preview.gogocash.co/* answered instead of Railway, so the served commit
// stayed frozen. Railway stamps x-railway-request-id on everything it serves.
const manifestUrl = "https://preview.gogocash.co/env-manifest.json";
const workerHeaders = () =>
  new Headers({ "cf-cache-status": "HIT", server: "cloudflare" });

test("stale manifest served outside Railway explains why", () => {
  const result = manifestFreshness({ commit: "b36c33015396" }, releaseSha, {
    url: manifestUrl,
    headers: workerHeaders(),
  });
  assert.equal(result.fresh, false);
  assert.match(result.origin, /preview\.gogocash\.co is not served by Railway/);
  assert.match(result.origin, /no x-railway-request-id/);
  assert.match(result.origin, /cf-cache-status: HIT/);
  assert.match(result.origin, /server: cloudflare/);
  assert.match(
    result.origin,
    /Cloudflare Worker route on preview\.gogocash\.co/,
  );
});

test("stale manifest served by Railway carries no origin diagnosis", () => {
  const result = manifestFreshness({ commit: "0ee36157989b" }, releaseSha, {
    url: manifestUrl,
    headers: new Headers({
      "x-railway-request-id": "uy_wRnEpRq20fOANipRofQ",
      "cf-cache-status": "DYNAMIC",
      server: "cloudflare",
    }),
  });
  assert.equal(result.fresh, false);
  assert.equal(result.origin, null);
});

test("fresh manifest stays fresh even when served outside Railway", () => {
  const result = manifestFreshness(
    { commit: releaseSha.slice(0, 12) },
    releaseSha,
    { url: manifestUrl, headers: workerHeaders() },
  );
  assert.equal(result.fresh, true);
  assert.equal(result.origin, null);
});

test("fetched manifest carries the response headers into the freshness check", async () => {
  const fakeFetch = async (url) => {
    assert.equal(url, manifestUrl);
    return new Response(JSON.stringify({ commit: "b36c33015396" }), {
      headers: workerHeaders(),
    });
  };
  const { manifest, served } = await fetchManifest(
    "https://preview.gogocash.co",
    fakeFetch,
  );
  const result = manifestFreshness(manifest, releaseSha, served);
  assert.match(result.origin, /not served by Railway/);
});
