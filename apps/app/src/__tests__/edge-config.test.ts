import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { FIREBASE_HELPER_HOST_PATTERN, INGEST_RATE } from "../../edge/contract.mjs";

/**
 * Guardrails for the customer web Worker's preview config (migration program
 * P1: workers_dev and preview_urls off). No route is declared: attaching
 * preview.gogocash.co is the owner-approved cutover, not a config default.
 */
const raw = readFileSync(path.resolve(__dirname, "../../edge/wrangler.preview.jsonc"), "utf8");
const config = JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) as Record<string, any>;

describe("edge config > wrangler.preview.jsonc", () => {
  it("exposure > given the preview Worker > then no workers.dev host, no preview URLs and no route yet", () => {
    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.routes).toBeUndefined();
    expect(config.route).toBeUndefined();
  });

  it("assets > given the static export > then the Worker sees every request and the platform adds no fallback", () => {
    expect(config.main).toBe("./worker.mjs");
    expect(config.assets).toEqual({
      directory: "../dist",
      binding: "ASSETS",
      run_worker_first: true,
      not_found_handling: "none",
      html_handling: "none",
    });
  });

  it("vars > given the Firebase helper host > then it passes the Dockerfile validation", () => {
    expect(config.vars.FIREBASE_HELPER_HOST).toMatch(FIREBASE_HELPER_HOST_PATTERN);
  });

  it("vars > given the preview lane > then the helper is the preview Firebase project, never production's", () => {
    // The preview build's EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN (Railway app-preview,
    // checked 2026-10-10). Production's project would send preview sign-in
    // through the wrong Firebase helper.
    expect(config.vars.FIREBASE_HELPER_HOST).toBe("gogocash-staging.firebaseapp.com");
    expect(config.vars.FIREBASE_HELPER_HOST).not.toBe("gogocash-7518f.firebaseapp.com");
  });

  it("ingest limit > given the rate-limit binding > then it matches nginx's 10 r/s plus burst 40 per 10 s", () => {
    expect(config.ratelimits).toEqual([
      { name: "INGEST_RATE_LIMITER", namespace_id: "1001", simple: { limit: INGEST_RATE.limitPerWindow, period: INGEST_RATE.windowSeconds } },
    ]);
  });

  it("logs > given PDPA and secret-bearing URLs > then Workers observability stays off", () => {
    expect(config.observability).toEqual({ enabled: false });
  });
});
