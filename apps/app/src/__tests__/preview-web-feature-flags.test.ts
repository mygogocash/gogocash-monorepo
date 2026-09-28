import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * The preview web app is built from docker-bake.hcl (an exact GHCR digest),
 * not from Railway variables, so its build-time flags live here. The v2 Home
 * engagement and in-app chat surfaces are on for the preview web only; the
 * cache-warm base target and the production target must keep them off, and
 * the runtime brakes stay the API kill switches.
 */
const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const bake = fs.readFileSync(path.join(mobileRoot, "../../docker-bake.hcl"), "utf8");

const PREVIEW_ONLY_FLAGS = [
  "EXPO_PUBLIC_ENABLE_DAILY_CHECKIN",
  "EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED",
  "EXPO_PUBLIC_ENABLE_FLASH_SALE",
  "EXPO_PUBLIC_ENABLE_FLOATING_WIDGET",
  "EXPO_PUBLIC_ENABLE_CHAT_HUB",
  "EXPO_PUBLIC_ENABLE_SUPPORT_CHAT",
] as const;

const preview = bake.slice(bake.indexOf('target "app-web-preview"'), bake.indexOf('target "backup-preview"'));
const cacheWarm = bake.slice(bake.indexOf('target "app-web"'), bake.indexOf('target "backup"'));
const production = bake.slice(bake.indexOf('target "app-web-production"'));

describe("docker-bake preview-only web feature flags", () => {
  it("finds all three app-web targets", () => {
    for (const block of [preview, cacheWarm, production]) expect(block.length).toBeGreaterThan(0);
  });

  it.each(PREVIEW_ONLY_FLAGS)("%s is on for the preview web", (flag) => {
    expect(preview).toMatch(new RegExp(`${flag}\\s+=\\s+"1"`));
  });

  it.each(PREVIEW_ONLY_FLAGS)("%s is pinned off on the cache-warm and production targets", (flag) => {
    expect(cacheWarm).toMatch(new RegExp(`${flag}\\s+=\\s+"0"`));
    expect(production).toMatch(new RegExp(`${flag}\\s+=\\s+"0"`));
  });

  it("keeps the money and ads flags off on the preview web", () => {
    expect(preview).toMatch(/EXPO_PUBLIC_ENABLE_REWARDED_ADS\s+=\s+"0"/);
    expect(preview).toMatch(/EXPO_PUBLIC_ENABLE_GOGOPASS\s+=\s+"0"/);
  });
});
