import assert from "node:assert/strict";
import test from "node:test";

import {
  checkConclusions,
  manifestFreshness,
  summarizeLaneRows,
} from "./promote-status.mjs";
import { LANES } from "./railway-lane-check.mjs";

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
