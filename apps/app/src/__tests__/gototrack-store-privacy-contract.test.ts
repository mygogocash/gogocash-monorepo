import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it } from "vitest";

const appRoot = process.cwd();

const readAppFile = (relativePath: string) => fs.readFileSync(path.join(appRoot, relativePath), "utf8");

describe("GoGoTrack store privacy contract", () => {
  it("matches the native detector permissions and platform support", () => {
    const appConfigSource = readAppFile("app.config.js");
    const pluginSource = readAppFile("plugins/withGototrackUsageAccess.js");
    const moduleConfig = JSON.parse(readAppFile("modules/gototrack-detector/expo-module.config.json")) as {
      platforms?: string[];
    };
    const privacyContract = readAppFile("docs/gototrack-store-privacy-contract.md");

    expect(appConfigSource).toContain("./plugins/withGototrackUsageAccess");
    expect(moduleConfig.platforms).toEqual(["android"]);
    expect(pluginSource).toContain("android.permission.PACKAGE_USAGE_STATS");
    expect(privacyContract).toContain("Declare Usage Access/restricted permission");

    for (const disallowedAccess of [
      "android.permission.QUERY_ALL_PACKAGES",
      "android.permission.BIND_NOTIFICATION_LISTENER_SERVICE",
      "<service",
      "android.permission.ACCESS_FINE_LOCATION",
      "android.permission.CAMERA",
      "android.permission.RECORD_AUDIO",
      "android.permission.READ_CONTACTS",
    ]) {
      expect(pluginSource).not.toContain(disallowedAccess);
      expect(privacyContract).toContain(`No \`${disallowedAccess}\``);
    }

    expect(privacyContract).toContain("App activity > Installed apps");
    expect(privacyContract).toContain("optional/user-controlled");
    expect(privacyContract).toContain("No GoGoTrack native detector");
    expect(privacyContract).toContain("No broad installed-app inventory upload");
  });

  /**
   * #973 — the assertions above are about the MANIFEST (permissions the app does
   * and does not request), which a source/doc string comparison can genuinely
   * verify. What it cannot verify is behaviour, and behaviour is exactly where the
   * contract had drifted: it claimed "No broad installed-app inventory upload"
   * while the runner posted every foreground package it saw, because the only
   * guardrail was this file checking that the sentence existed.
   *
   * The behavioural proof now lives with the behaviour —
   * `gototrack-detection-runner.test.ts` (non-merchant package ⇒ nothing
   * uploaded), `gototrack-nudge.render.test.tsx` (empty catalogue ⇒ nothing
   * uploaded) and, server-side, `gototrack.service.spec.ts` (unmatched ⇒ no
   * package_name/url/notification_text) plus
   * `gototrack-detection-event.schema.spec.ts` (90-day TTL).
   *
   * This case guards only the seam those tests rely on: the runner must keep
   * taking a REQUIRED merchant-package predicate, and must consult it before
   * uploading. If it became optional, broad upload would be reachable again by
   * omitting an argument — and the tests above would still pass, because they
   * always pass one.
   */
  it("keeps the merchant-package filter a required, non-bypassable argument", () => {
    const runnerSource = readAppFile("src/gototrack/detectionRunner.ts");

    expect(runnerSource).toMatch(
      /isMerchantPackage:\s*\(packageName:\s*string\)\s*=>\s*boolean;/,
    );
    expect(runnerSource).not.toMatch(/isMerchantPackage\?:/);

    const pollBody = runnerSource.slice(
      runnerSource.indexOf("async pollForegroundPackage"),
    );
    const filterAt = pollBody.indexOf("options.isMerchantPackage(");
    const uploadAt = pollBody.indexOf("options.api.detect(");
    expect(filterAt).toBeGreaterThan(-1);
    expect(uploadAt).toBeGreaterThan(-1);
    expect(filterAt).toBeLessThan(uploadAt);
  });
});
