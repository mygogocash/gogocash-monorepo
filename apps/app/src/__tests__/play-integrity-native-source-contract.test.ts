import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * CI never compiles this Kotlin (the Android Gradle build is dispatch-only, see
 * modules/gototrack-detector/README.md), so the Play Integrity bridge is pinned
 * by source strings instead. Each assertion names an API the JavaScript helper
 * in src/withdraw/playIntegrity.ts depends on.
 */
const testDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(testDir, "../..");
const moduleRoot = resolve(mobileRoot, "modules/play-integrity");

function readModuleFile(relativePath: string): string {
  return readFileSync(resolve(moduleRoot, relativePath), "utf8");
}

const kotlinPath =
  "android/src/main/java/co/gogocash/integrity/PlayIntegrityModule.kt";

describe("Play Integrity native module layout", () => {
  it("mirrors the other local Android modules file for file", () => {
    for (const relativePath of [
      "expo-module.config.json",
      "package.json",
      "index.ts",
      "android/build.gradle",
      "android/src/main/AndroidManifest.xml",
      kotlinPath,
    ]) {
      expect(
        existsSync(resolve(moduleRoot, relativePath)),
        `${relativePath} is missing`,
      ).toBe(true);
    }
  });

  it("registers the Android-only co.gogocash.integrity module", () => {
    const config = JSON.parse(readModuleFile("expo-module.config.json")) as {
      android?: { modules?: string[] };
      platforms?: string[];
    };
    expect(config.platforms).toEqual(["android"]);
    expect(config.android?.modules).toEqual([
      "co.gogocash.integrity.PlayIntegrityModule",
    ]);

    const pkg = JSON.parse(readModuleFile("package.json")) as {
      main?: string;
      private?: boolean;
    };
    expect(pkg.main).toBe("index.ts");
    expect(pkg.private).toBe(true);
  });

  it("pins the 1.6.0 client library and asks for no permissions", () => {
    const gradle = readModuleFile("android/build.gradle");
    expect(gradle).toContain('namespace "co.gogocash.integrity"');
    expect(gradle).toContain("com.google.android.play:integrity:1.6.0");

    const manifest = readModuleFile("android/src/main/AndroidManifest.xml");
    expect(manifest).not.toContain("<uses-permission");
    expect(manifest).not.toContain("<service");
    expect(manifest).not.toContain("<receiver");
    expect(manifest).not.toContain("<activity");
  });
});

describe("Play Integrity Kotlin bridge", () => {
  const source = readModuleFile(kotlinPath);

  it("exposes the PlayIntegrity module with requestToken and showDialog", () => {
    expect(source).toContain("package co.gogocash.integrity");
    expect(source).toContain('Name("PlayIntegrity")');
    expect(source).toContain(
      'AsyncFunction("requestToken") { nonce: String, cloudProjectNumber: String?, promise: Promise ->',
    );
    expect(source).toContain(
      'AsyncFunction("showDialog") { handle: String, typeCode: Int, promise: Promise ->',
    );
  });

  it("requests a classic token bound to the server nonce", () => {
    expect(source).toContain("IntegrityManagerFactory.create(");
    expect(source).toContain("IntegrityTokenRequest.builder()");
    expect(source).toContain(".setNonce(nonce)");
    expect(source).toContain(".setCloudProjectNumber(");
    expect(source).toContain(".requestIntegrityToken(");
    expect(source).toContain("response.token()");
  });

  it("resolves integrity errors as data instead of rejecting", () => {
    expect(source).toContain("is IntegrityServiceException");
    expect(source).toContain("exception.errorCode");
    expect(source).toContain("exception.isRemediable");
    expect(source).toContain('"ok" to false');
    expect(source).toContain('"ok" to true');
    expect(source).not.toContain("promise.reject(");
  });

  it("uses the 1.5.0+ IntegrityManager.showDialog API, never the deprecated response method", () => {
    expect(source).toContain("IntegrityDialogRequest.builder()");
    expect(source).toContain(".setActivity(activity)");
    expect(source).toContain(".setTypeCode(typeCode)");
    expect(source).toContain(".setIntegrityResponse(");
    expect(source).toContain("IntegrityDialogRequest.IntegrityResponse.TokenResponse(");
    expect(source).toContain("IntegrityDialogRequest.IntegrityResponse.ExceptionDetails(");
    expect(source).toMatch(/integrityManager\s*\.showDialog\(request\)/);
    expect(source).toContain("appContext.currentActivity");
    // IntegrityTokenResponse.showDialog(Activity, int) is deprecated since 1.5.0.
    expect(source).not.toMatch(/response\.showDialog\(/);
  });

  it("keeps a bounded, expiring handle map and consumes a handle once", () => {
    expect(source).toContain("MAX_HANDLES = 8");
    expect(source).toContain("HANDLE_TTL_MILLIS = 10L * 60L * 1000L");
    expect(source).toContain("UUID.randomUUID()");
    expect(source).toContain("handles.take(handle)");
    expect(source).toContain("@Synchronized");
  });

  it("consumes the handle on every showDialog call, even when no dialog can be drawn", () => {
    // PI-SPEC §7: a handle is good for exactly one showDialog call. Taking it
    // before the Activity / type-code checks means an early -1 cannot leave a
    // stale integrity response behind for a second call.
    const showDialogBody = source.slice(
      source.indexOf("private fun showDialog("),
      source.indexOf("class IntegrityHandleStore"),
    );
    const take = showDialogBody.indexOf("handles.take(handle)");
    expect(take).toBeGreaterThan(-1);
    expect(take).toBeLessThan(showDialogBody.indexOf("appContext.currentActivity"));
    expect(take).toBeLessThan(showDialogBody.indexOf("DIALOG_TYPE_CODES"));
  });

  it("never logs integrity material", () => {
    expect(source).not.toMatch(/\bLog\.[deiwv]\(/);
    expect(source).not.toContain("println(");
    expect(source).not.toContain("printStackTrace");
  });
});

describe("Play Integrity JavaScript seam", () => {
  it("loads the optional native module so web, iOS and Expo Go resolve null", () => {
    const seam = readModuleFile("index.ts");
    expect(seam).toContain('from "expo"');
    expect(seam).toContain(
      'requireOptionalNativeModule<PlayIntegrityModule>("PlayIntegrity")',
    );
  });

  it("keeps the integrity package in the release R8 keep list", () => {
    const rules = readFileSync(
      resolve(mobileRoot, "proguard-rules.extra.pro"),
      "utf8",
    );
    expect(rules).toContain("-keep class co.gogocash.integrity.** { *; }");
  });
});
