import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { writeAssetLinks } from "../../scripts/finalize-web-routes.mjs";
import {
  HOSTED_BUILD_ENV_NAME,
  resolveAssetLinksEnvironment,
} from "../../scripts/webExportEnvGuard.mjs";

/**
 * Digital Asset Links per environment (#2994).
 *
 * Wallets (Mobile Wallet Adapter) and Android App Links verify an APK by
 * looking for its signing certificate in /.well-known/assetlinks.json on the
 * web origin. Production hosts must trust ONLY the Play App Signing key. The
 * Play UPLOAD key (the EAS-managed keystore, usable from CI runners) signs the
 * sideloaded dappstore-devnet APK and may only ever be trusted by the
 * staging/preview artifact.
 */

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

// SHA-256 of the Play App Signing certificate for co.gogocash.app (the key
// Play re-signs every store install with; registered on Firebase gogocash-7518f).
const PLAY_APP_SIGNING_SHA256 =
  "50:ED:E1:75:7A:7A:2E:3B:AF:A2:D4:5F:8D:31:2E:12:47:42:84:E5:8D:3D:69:10:9C:E6:6E:26:2B:09:43:C9";
// SHA-256 of the Play UPLOAD certificate, i.e. the EAS-managed keystore that
// signs internal/preview APKs (dappstore-devnet, Depot run 0km55vsjgn). Public
// certificate data, not a secret. Must never appear in the production file.
const PLAY_UPLOAD_KEY_SHA256 =
  "55:93:C2:41:08:1C:EF:B1:BA:92:19:5E:BD:05:79:0F:1F:03:93:49:E0:BF:63:8D:16:66:34:53:E1:54:93:C4";

/** Every fingerprint the PRODUCTION file is allowed to carry. */
const PRODUCTION_FINGERPRINT_ALLOWLIST = new Set([PLAY_APP_SIGNING_SHA256]);

// The bytes every production host served on 2026-10-02 (curl -4, 324 bytes).
// Production must stay byte-identical, so the file is copied, never re-serialized.
const PRODUCTION_FILE_SHA256 =
  "fae80c4b3c8bc4cb2ed785a995014a1472553a3807edd16753a4778265b9f482";

const RELATION = ["delegate_permission/common.handle_all_urls"];
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

const PRODUCTION_FILE = path.join(
  mobileRoot,
  "well-known/assetlinks.production.json",
);
const STAGING_FILE = path.join(
  mobileRoot,
  "well-known/assetlinks.staging.json",
);

interface Statement {
  relation: string[];
  target: {
    namespace: string;
    package_name: string;
    sha256_cert_fingerprints: string[];
  };
}

function parse(file: string): Statement[] {
  return JSON.parse(fs.readFileSync(file, "utf8")) as Statement[];
}

function fingerprints(statements: Statement[]): string[] {
  return statements.flatMap((s) => s.target.sha256_cert_fingerprints);
}

function tmpOutputDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "gogocash-assetlinks-"));
}

function emitted(outputDir: string): string {
  return path.join(outputDir, ".well-known", "assetlinks.json");
}

function seedStale(outputDir: string): void {
  fs.mkdirSync(path.join(outputDir, ".well-known"), { recursive: true });
  fs.copyFileSync(STAGING_FILE, emitted(outputDir));
}

describe("assetlinks per environment", () => {
  describe("given the committed production file", () => {
    it("then it is byte-identical to what production serves today", () => {
      const sha = createHash("sha256")
        .update(fs.readFileSync(PRODUCTION_FILE))
        .digest("hex");
      expect(sha).toBe(PRODUCTION_FILE_SHA256);
    });

    it("then it trusts exactly the Play App Signing key", () => {
      expect(parse(PRODUCTION_FILE)).toEqual([
        {
          relation: RELATION,
          target: {
            namespace: "android_app",
            package_name: "co.gogocash.app",
            sha256_cert_fingerprints: [PLAY_APP_SIGNING_SHA256],
          },
        },
      ]);
    });

    it("then it never trusts the upload key or any non-production fingerprint", () => {
      const raw = fs.readFileSync(PRODUCTION_FILE, "utf8").toUpperCase();
      expect(raw).not.toContain(PLAY_UPLOAD_KEY_SHA256);
      // Colon-free form too, so a reformatted fingerprint cannot slip through.
      expect(raw.replace(/[^0-9A-F]/g, "")).not.toContain(
        PLAY_UPLOAD_KEY_SHA256.replace(/:/g, ""),
      );
      const outsideAllowlist = fingerprints(parse(PRODUCTION_FILE)).filter(
        (fp) => !PRODUCTION_FINGERPRINT_ALLOWLIST.has(fp),
      );
      expect(outsideAllowlist).toEqual([]);
    });
  });

  describe("given the committed staging file", () => {
    it("then it is one handle_all_urls statement for co.gogocash.app", () => {
      const statements = parse(STAGING_FILE);
      expect(statements).toHaveLength(1);
      expect(statements[0].relation).toEqual(RELATION);
      expect(statements[0].target.namespace).toBe("android_app");
      expect(statements[0].target.package_name).toBe("co.gogocash.app");
    });

    it("then it trusts the Play App Signing key AND the upload key, nothing else", () => {
      const fps = fingerprints(parse(STAGING_FILE));
      expect(fps).toHaveLength(2);
      expect(new Set(fps)).toEqual(
        new Set([PLAY_APP_SIGNING_SHA256, PLAY_UPLOAD_KEY_SHA256]),
      );
    });

    it("then it is a superset of production", () => {
      const staging = new Set(fingerprints(parse(STAGING_FILE)));
      for (const fp of fingerprints(parse(PRODUCTION_FILE))) {
        expect(staging.has(fp)).toBe(true);
      }
    });
  });

  it("given both files > every fingerprint is colon-separated uppercase SHA-256", () => {
    const all = [
      ...fingerprints(parse(PRODUCTION_FILE)),
      ...fingerprints(parse(STAGING_FILE)),
    ];
    expect(all.filter((fp) => !FINGERPRINT.test(fp))).toEqual([]);
  });

  it("given public/ is copied verbatim by expo export > no env-blind assetlinks.json lives there", () => {
    // A copy in public/ would ship on every artifact, and a skipped or failed
    // finalize step would silently serve it on the wrong environment.
    expect(
      fs.existsSync(
        path.join(mobileRoot, "public/.well-known/assetlinks.json"),
      ),
    ).toBe(false);
  });

  describe("given the selection truth table (APP_ENV x frontend host)", () => {
    it.each([
      ["production", "https://gogocash.co", "production"],
      ["production", "https://app.gogocash.co", "production"],
      ["staging", "https://preview.gogocash.co", "staging"],
      ["staging", "https://app-staging.gogocash.co", "staging"],
      ["PRODUCTION", "https://gogocash.co", "production"],
      [" staging ", " https://preview.gogocash.co ", "staging"],
      ["production", "https://app.gogocash.co/", "production"],
      ["staging", "https://preview.gogocash.co/some/path?x=1", "staging"],
    ])("(%j, %j) -> %s", (appEnv, frontendUrl, expected) => {
      expect(resolveAssetLinksEnvironment({ appEnv, frontendUrl })).toBe(
        expected,
      );
    });

    it.each([
      // APP_ENV and host disagree: never let a production host get staging.
      ["staging", "https://app.gogocash.co"],
      ["staging", "https://gogocash.co"],
      ["production", "https://preview.gogocash.co"],
      ["production", "https://app-staging.gogocash.co"],
      // Missing or unknown APP_ENV (env.ts records a deploy that forgot it).
      [undefined, "https://app.gogocash.co"],
      ["", "https://gogocash.co"],
      ["development", "https://app.gogocash.co"],
      ["preview", "https://preview.gogocash.co"],
      ["dev", "https://app-staging.gogocash.co"],
      // Missing or unknown host.
      ["production", undefined],
      ["production", ""],
      ["production", "https://www.gogocash.co"],
      ["production", "https://beta.gogocash.co"],
      ["staging", "https://beta.gogocash.co"],
      ["production", "https://app.gogocash.co:8443"],
      ["production", "http://app.gogocash.co"],
      ["staging", "http://localhost:8081"],
      ["production", "app.gogocash.co"],
      ["production", "not a url"],
      ["production", "https://app.gogocash.co.evil.example"],
    ])("(%j, %j) -> throws", (appEnv, frontendUrl) => {
      expect(() =>
        resolveAssetLinksEnvironment({ appEnv, frontendUrl }),
      ).toThrowError(/assetlinks/);
    });
  });

  describe("given writeAssetLinks", () => {
    it("then production inputs emit the production file byte-for-byte", () => {
      const outputDir = tmpOutputDir();
      seedStale(outputDir);
      const result = writeAssetLinks({
        outputDir,
        env: {
          EXPO_PUBLIC_APP_ENV: "production",
          EXPO_PUBLIC_FRONTEND_URL: "https://gogocash.co",
          [HOSTED_BUILD_ENV_NAME]: "1",
        },
      });
      expect(result.environment).toBe("production");
      expect(
        fs
          .readFileSync(emitted(outputDir))
          .equals(fs.readFileSync(PRODUCTION_FILE)),
      ).toBe(true);
    });

    it("then staging inputs emit the staging file byte-for-byte", () => {
      const outputDir = tmpOutputDir();
      const result = writeAssetLinks({
        outputDir,
        env: {
          EXPO_PUBLIC_APP_ENV: "staging",
          EXPO_PUBLIC_FRONTEND_URL: "https://preview.gogocash.co",
          [HOSTED_BUILD_ENV_NAME]: "1",
        },
      });
      expect(result.environment).toBe("staging");
      expect(
        fs
          .readFileSync(emitted(outputDir))
          .equals(fs.readFileSync(STAGING_FILE)),
      ).toBe(true);
    });

    it("then the unhosted legacy staging export (cloudbuild) still gets the staging file", () => {
      const outputDir = tmpOutputDir();
      const result = writeAssetLinks({
        outputDir,
        env: {
          EXPO_PUBLIC_APP_ENV: "staging",
          EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
        },
      });
      expect(result.environment).toBe("staging");
      expect(fs.existsSync(emitted(outputDir))).toBe(true);
    });

    it("then a mismatch throws and leaves no assetlinks.json behind, even a stale one", () => {
      const outputDir = tmpOutputDir();
      seedStale(outputDir);
      expect(() =>
        writeAssetLinks({
          outputDir,
          env: {
            EXPO_PUBLIC_APP_ENV: "staging",
            EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
            [HOSTED_BUILD_ENV_NAME]: "1",
          },
        }),
      ).toThrowError(/assetlinks/);
      expect(fs.existsSync(emitted(outputDir))).toBe(false);
    });

    it("then a hosted build with neither var set throws", () => {
      const outputDir = tmpOutputDir();
      expect(() =>
        writeAssetLinks({ outputDir, env: { [HOSTED_BUILD_ENV_NAME]: "1" } }),
      ).toThrowError(/assetlinks/);
      expect(fs.existsSync(emitted(outputDir))).toBe(false);
    });

    it("then an unhosted local export with neither var set writes nothing and clears a stale file", () => {
      const outputDir = tmpOutputDir();
      seedStale(outputDir);
      const result = writeAssetLinks({ outputDir, env: {} });
      expect(result.environment).toBeNull();
      expect(fs.existsSync(emitted(outputDir))).toBe(false);
    });

    it("then an unhosted export with only ONE var set still has to pair", () => {
      const outputDir = tmpOutputDir();
      expect(() =>
        writeAssetLinks({
          outputDir,
          env: { EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co" },
        }),
      ).toThrowError(/assetlinks/);
      expect(fs.existsSync(emitted(outputDir))).toBe(false);
    });
  });

  describe("given the real CLI entrypoint (the export:web tail)", () => {
    function runCli(env: Record<string, string>) {
      const outputDir = tmpOutputDir();
      fs.writeFileSync(
        path.join(outputDir, "index.html"),
        fs.readFileSync(path.join(mobileRoot, "public", "index.html"), "utf8"),
      );
      const childEnv: Record<string, string> = { PATH: process.env.PATH ?? "" };
      const result = spawnSync(
        process.execPath,
        ["scripts/finalize-web-routes.mjs", "--output-dir", outputDir],
        {
          cwd: mobileRoot,
          // Only what the test passes, so no ambient EXPO_PUBLIC_* leaks in.
          env: { ...childEnv, ...env } as NodeJS.ProcessEnv,
          encoding: "utf8",
        },
      );
      return { outputDir, result };
    }

    it("then a production-host build lands the production file", () => {
      const { outputDir, result } = runCli({
        EXPO_PUBLIC_APP_ENV: "production",
        EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
        [HOSTED_BUILD_ENV_NAME]: "1",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(
        fs
          .readFileSync(emitted(outputDir))
          .equals(fs.readFileSync(PRODUCTION_FILE)),
      ).toBe(true);
    });

    it("then a staging-host build lands the staging file", () => {
      const { outputDir, result } = runCli({
        EXPO_PUBLIC_APP_ENV: "staging",
        EXPO_PUBLIC_FRONTEND_URL: "https://preview.gogocash.co",
        [HOSTED_BUILD_ENV_NAME]: "1",
      });
      expect(result.status, result.stderr).toBe(0);
      expect(
        fs
          .readFileSync(emitted(outputDir))
          .equals(fs.readFileSync(STAGING_FILE)),
      ).toBe(true);
    });

    it("then a mislabelled production-host build fails the export", () => {
      const { outputDir, result } = runCli({
        EXPO_PUBLIC_APP_ENV: "staging",
        EXPO_PUBLIC_FRONTEND_URL: "https://gogocash.co",
        [HOSTED_BUILD_ENV_NAME]: "1",
      });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/assetlinks/);
      expect(fs.existsSync(emitted(outputDir))).toBe(false);
    });

    // The CLI guard used to compare import.meta.url with a hand-built
    // `file://${argv[1]}`. import.meta.url is the realpath, percent-encoded;
    // argv[1] is neither. Any space, non-ASCII byte or symlink in the checkout
    // path made the guard false, so the export tail exited 0 having written
    // no route shells and no assetlinks.json, skipping the fail-closed check.
    describe("when the script is reached through a symlinked path with a space", () => {
      function runViaSymlink(env: Record<string, string>) {
        const linkParent = fs.mkdtempSync(
          path.join(os.tmpdir(), "gogocash cli guard "),
        );
        const linkDir = path.join(linkParent, "scripts link");
        fs.symlinkSync(path.join(mobileRoot, "scripts"), linkDir, "dir");
        const outputDir = tmpOutputDir();
        fs.writeFileSync(
          path.join(outputDir, "index.html"),
          fs.readFileSync(
            path.join(mobileRoot, "public", "index.html"),
            "utf8",
          ),
        );
        const result = spawnSync(
          process.execPath,
          [
            path.join(linkDir, "finalize-web-routes.mjs"),
            "--output-dir",
            outputDir,
          ],
          {
            cwd: mobileRoot,
            env: {
              ...({ PATH: process.env.PATH ?? "" } as Record<string, string>),
              ...env,
            } as NodeJS.ProcessEnv,
            encoding: "utf8",
          },
        );
        return { outputDir, result };
      }

      it("then the production pair still lands the production file", () => {
        const { outputDir, result } = runViaSymlink({
          EXPO_PUBLIC_APP_ENV: "production",
          EXPO_PUBLIC_FRONTEND_URL: "https://gogocash.co",
          [HOSTED_BUILD_ENV_NAME]: "1",
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toMatch(/finalize-web-routes: wrote/);
        expect(
          fs
            .readFileSync(emitted(outputDir))
            .equals(fs.readFileSync(PRODUCTION_FILE)),
        ).toBe(true);
      });

      it("then a mislabelled build still fails the export", () => {
        const { outputDir, result } = runViaSymlink({
          EXPO_PUBLIC_APP_ENV: "staging",
          EXPO_PUBLIC_FRONTEND_URL: "https://gogocash.co",
          [HOSTED_BUILD_ENV_NAME]: "1",
        });
        expect(result.status).not.toBe(0);
        expect(result.stderr).toMatch(/assetlinks/);
        expect(fs.existsSync(emitted(outputDir))).toBe(false);
      });
    });
  });

  describe("given the build wiring", () => {
    it("then export:web still ends in finalize-web-routes with config via env, not argv", () => {
      const pkg = JSON.parse(
        fs.readFileSync(path.join(mobileRoot, "package.json"), "utf8"),
      ) as { scripts: Record<string, string> };
      expect(pkg.scripts["export:web"]).toMatch(
        /&& node scripts\/finalize-web-routes\.mjs --output-dir \$\{WEB_EXPORT_DIR:-dist\}$/,
      );
    });

    it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
      "then %s runs export:web without trailing npm argv",
      (dockerfile) => {
        const text = fs.readFileSync(path.join(mobileRoot, dockerfile), "utf8");
        const exportLines = text
          .split("\n")
          .filter((line) => /^RUN\b.*npm run export:web/.test(line));
        expect(exportLines).toHaveLength(1);
        expect(exportLines[0]).not.toMatch(/ -- /);
      },
    );

    // Belt and braces for the hosted image: whatever happens inside the export
    // tail, an image whose dist/ has no assetlinks.json must not bake. The
    // assertion sits after the export and before the nginx stage copies dist/.
    it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
      "then %s refuses to bake an image without dist/.well-known/assetlinks.json",
      (dockerfile) => {
        const lines = fs
          .readFileSync(path.join(mobileRoot, dockerfile), "utf8")
          .split("\n");
        const exportAt = lines.findIndex((line) =>
          /^RUN\b.*npm run export:web/.test(line),
        );
        const guardAt = lines.findIndex((line) =>
          /^RUN test -s \/app\/apps\/app\/dist\/\.well-known\/assetlinks\.json$/.test(
            line,
          ),
        );
        const copyAt = lines.findIndex((line) =>
          /^COPY --from=build \/app\/apps\/app\/dist /.test(line),
        );
        expect(exportAt).toBeGreaterThan(-1);
        expect(guardAt).toBeGreaterThan(exportAt);
        expect(copyAt).toBeGreaterThan(guardAt);
      },
    );
  });
});
