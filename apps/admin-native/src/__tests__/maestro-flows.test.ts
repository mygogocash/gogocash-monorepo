import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  AUTHENTICATED_FLOWS,
  maestroEnvArgs,
  planAuthenticatedRun,
} from "../../scripts/maestro-authenticated.mjs";

const ROOT = path.resolve(__dirname, "../..");
const MAESTRO = path.join(ROOT, ".maestro");

function yamlFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".yaml"))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));
}

const FLOW_FILES = yamlFiles(MAESTRO);
const SOURCE = [
  ...sourceFiles(path.join(ROOT, "src")),
  ...sourceFiles(path.join(ROOT, "app")),
]
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");

describe("maestro flows", () => {
  it("exist for the logged-out and authenticated sets", () => {
    expect(FLOW_FILES.length).toBeGreaterThanOrEqual(6);
  });

  it("target THIS app, never the customer app", () => {
    // co.gogocash.app is the customer bundle. A flow pointed at it would pass
    // against a completely different application.
    for (const file of FLOW_FILES) {
      const body = readFileSync(file, "utf8");
      expect(body, file).toContain("appId: co.gogocash.admin");
      expect(body, file).not.toContain("co.gogocash.app");
    }
  });

  it("only deep-link through this app's own scheme", () => {
    for (const file of FLOW_FILES) {
      for (const link of readFileSync(file, "utf8").matchAll(
        /openLink:\s*(\S+)/g,
      )) {
        expect(link[1], file).toMatch(/^gogocash-admin:\/\//);
      }
    }
  });

  it("selects only testIDs that actually render", () => {
    // The drift this catches: renaming a testID in a screen leaves the flow
    // green-looking in review and failing only on a device, hours later.
    const ids = new Set<string>();
    for (const file of FLOW_FILES) {
      for (const match of readFileSync(file, "utf8").matchAll(
        /\bid:\s*"([^"]+)"/g,
      )) {
        ids.add(match[1]);
      }
    }
    expect(ids.size).toBeGreaterThan(0);
    for (const id of ids) {
      expect(SOURCE.includes(`testID="${id}"`), `testID ${id}`).toBe(true);
    }
  });
});

describe("planAuthenticatedRun", () => {
  it("runs nothing when no credentials are present", () => {
    const { runnable, skipped } = planAuthenticatedRun({});
    // Silently running zero flows and exiting 0 would report a green E2E suite
    // that never signed in.
    expect(runnable).toEqual([]);
    expect(skipped.length).toBe(Object.keys(AUTHENTICATED_FLOWS).length);
  });

  it("reports EVERY missing variable, not just the first", () => {
    const { skipped } = planAuthenticatedRun({ ADMIN_EMAIL: "e2e@test.co" });
    const rbac = skipped.find((s) => s.flow.includes("rbac-viewer"));
    expect(rbac?.missing).toEqual(["ADMIN_PASSWORD", "BRAND_ID"]);
  });

  it("runs the credential-only flows without BRAND_ID, and skips rbac", () => {
    const { runnable, skipped } = planAuthenticatedRun({
      ADMIN_EMAIL: "e2e@test.co",
      ADMIN_PASSWORD: "x",
    });
    expect(runnable).toHaveLength(3);
    expect(skipped).toEqual([
      {
        flow: ".maestro/flows/authenticated/rbac-viewer.yaml",
        missing: ["BRAND_ID"],
      },
    ]);
  });

  it("treats a blank variable as absent", () => {
    const { runnable } = planAuthenticatedRun({
      ADMIN_EMAIL: "  ",
      ADMIN_PASSWORD: "x",
    });
    expect(runnable).toEqual([]);
  });
});

describe("maestroEnvArgs", () => {
  it("passes only the variables the flows reference", () => {
    const args = maestroEnvArgs({
      ADMIN_EMAIL: "e2e@test.co",
      ADMIN_PASSWORD: "x",
      AWS_SECRET_ACCESS_KEY: "must-not-leak",
    });
    expect(args).toEqual([
      "-e",
      "ADMIN_EMAIL=e2e@test.co",
      "-e",
      "ADMIN_PASSWORD=x",
    ]);
  });
});
