import assert from "node:assert/strict";
import test from "node:test";

import {
  checkConclusions,
  describeLaneGap,
  manifestFreshness,
  summarizeLaneRows,
  LANE_APP_PROBES,
  staleAppProblem,
} from "./promote-status.mjs";
import { LANES } from "./railway-lane-check.mjs";
import { RAILWAY_APP_DOMAIN } from "./railway-repin-preview-app.mjs";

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

test("check conclusions pick the newest run per check", () => {
  const conclusions = checkConclusions([
    {
      name: "CI / CI gate",
      conclusion: "failure",
      started_at: "2026-08-12T07:00:00Z",
    },
    {
      name: "CI / CI gate",
      conclusion: "success",
      started_at: "2026-08-12T08:00:00Z",
    },
  ]);
  const gate = conclusions.find((check) => check.name === "CI gate");
  assert.equal(gate.conclusion, "success");
});

test("check conclusions mark checks that never ran as absent", () => {
  const conclusions = checkConclusions([]);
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
  const conclusions = checkConclusions([]);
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

// 2026-10-13: preview.gogocash.co is the Cloudflare Worker gogocash-app-web-preview,
// uploaded separately from Railway, so preview is observed in two places.
test("preview reads the digest pin from Railway's own domain, then the public Worker", () => {
  assert.deepEqual(
    LANE_APP_PROBES.preview.map((probe) => [probe.kind, probe.url]),
    [
      ["railway", `https://${RAILWAY_APP_DOMAIN}`],
      ["worker", "https://preview.gogocash.co"],
    ],
  );
});

test("production still has one app probe, its public host", () => {
  assert.deepEqual(
    LANE_APP_PROBES.production.map((probe) => [probe.kind, probe.url]),
    [["app", "https://app.gogocash.co"]],
  );
});

test("a stale Railway app is reported as a stale digest pin", () => {
  const message = staleAppProblem("preview", "railway", "60e54903a143", "b36c3301539686edd9910ebda89f55d61c5dbb54");
  assert.match(message, /Railway/);
  assert.match(message, /pin/);
  assert.match(message, /60e54903a143/);
  assert.match(message, /b36c33015396/);
});

test("a stale public Worker is reported as an upload, not a pin problem", () => {
  const message = staleAppProblem("preview", "worker", "60e54903a143", "b36c3301539686edd9910ebda89f55d61c5dbb54");
  assert.match(message, /gogocash-app-web-preview/);
  assert.match(message, /upload/);
  assert.doesNotMatch(message, /pin/);
});
