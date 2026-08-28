import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isWebMcpEnabled,
  resolveWebMcpEnabled,
} from "@mobile/config/featureFlags";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (p: string) =>
  fs.readFileSync(path.join(mobileRoot, p), "utf8");

describe("resolveWebMcpEnabled", () => {
  it("given unset > then WebMCP is off", () => {
    expect(resolveWebMcpEnabled(undefined)).toBe(false);
  });

  it("given any value other than the literal 1 > then it stays off", () => {
    for (const value of ["", "0", "true", "yes", "on"]) {
      expect(resolveWebMcpEnabled(value)).toBe(false);
    }
  });

  it('given the literal "1" > then WebMCP is on', () => {
    expect(resolveWebMcpEnabled("1")).toBe(true);
  });
});

describe("isWebMcpEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("given the flag is unset > then returns false", () => {
    delete process.env.EXPO_PUBLIC_ENABLE_WEBMCP;
    expect(isWebMcpEnabled()).toBe(false);
  });

  it('given the literal "1" > then returns true', () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_WEBMCP", "1");
    expect(isWebMcpEnabled()).toBe(true);
  });
});

describe("WebMCP flag wiring (source-pinned, fail-closed)", () => {
  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares ARG=0 and ENV for the fail-closed flag",
    (dockerfile) => {
      const src = readMobileFile(dockerfile);
      expect(src).toMatch(/^ARG EXPO_PUBLIC_ENABLE_WEBMCP=0$/m);
      expect(src).toContain(
        "EXPO_PUBLIC_ENABLE_WEBMCP=$EXPO_PUBLIC_ENABLE_WEBMCP",
      );
    },
  );

  it('eas.json store profiles pin the flag to "0"', () => {
    const eas = JSON.parse(readMobileFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    expect(eas.build.closedtest.env?.EXPO_PUBLIC_ENABLE_WEBMCP).toBe("0");
    expect(eas.build.beta.env?.EXPO_PUBLIC_ENABLE_WEBMCP).toBe("0");
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_WEBMCP).toBe("0");
  });

  it("env example documents the flag as fail-closed", () => {
    const example = readMobileFile(".env.example");
    expect(example).toContain("EXPO_PUBLIC_ENABLE_WEBMCP");
    expect(example).toMatch(/ONLY the literal "1"/);
  });

  it("docker-bake enables WebMCP on preview only", () => {
    const bake = fs.readFileSync(
      path.join(mobileRoot, "../../docker-bake.hcl"),
      "utf8",
    );
    const preview = bake.slice(
      bake.indexOf('target "app-web-preview"'),
      bake.indexOf('target "backup-preview"'),
    );
    const cacheWarm = bake.slice(
      bake.indexOf('target "app-web"'),
      bake.indexOf('target "backup"'),
    );
    const production = bake.slice(bake.indexOf('target "app-web-production"'));
    expect(preview).toMatch(/EXPO_PUBLIC_ENABLE_WEBMCP\s+=\s+"1"/);
    expect(cacheWarm).toMatch(/EXPO_PUBLIC_ENABLE_WEBMCP\s+=\s+"0"/);
    expect(production).toMatch(/EXPO_PUBLIC_ENABLE_WEBMCP\s+=\s+"0"/);
  });

  it("the root layout mounts WebMcpRoot", () => {
    const layout = readMobileFile("app/_layout.tsx");
    expect(layout).toContain("WebMcpRoot");
  });

  it("webmcp tools never import GoGoTrack agent APIs or mint helpers", () => {
    const dir = path.join(mobileRoot, "src/webmcp");
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
      const src = fs.readFileSync(path.join(dir, file), "utf8");
      expect(src).not.toMatch(/gototrack-mcp|gototrack-agent|\/agent\/v1\/gototrack/);
      expect(src).not.toMatch(/mintUserTrackingLink/);
    }
  });
});
