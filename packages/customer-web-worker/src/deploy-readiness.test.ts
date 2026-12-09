import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  MAX_WORKER_BUNDLE_BYTES,
  buildDeployDryRunConfig,
  parseShareApiHostFromUrl,
  parseWranglerConfig,
  resolveDeployProxyVars,
  resolveWranglerCommand,
  runDeployReadinessCheck,
  stripJsonc,
  validateBaselineWranglerConfig,
  validateProxyHost,
  type WranglerConfig,
} from "./deploy-readiness.ts";

const PACKAGE_DIR = join(import.meta.dirname, "..");

function checkedInWranglerConfig(): WranglerConfig {
  const raw = readFileSync(join(PACKAGE_DIR, "wrangler.jsonc"), "utf8");
  return validateBaselineWranglerConfig(parseWranglerConfig(raw));
}

test("stripJsonc preserves https URLs inside strings while stripping comments and trailing commas", () => {
  const raw = `{
    // line comment with https://ignored.invalid
    "url": "https://api-preview.gogocash.co/share",
    /* block
       comment */
    "items": [1, 2,],
  }`;
  assert.deepEqual(JSON.parse(stripJsonc(raw)), {
    url: "https://api-preview.gogocash.co/share",
    items: [1, 2],
  });
});

test("checked-in wrangler.jsonc satisfies baseline safety invariants and keeps .invalid placeholders", () => {
  const config = checkedInWranglerConfig();
  assert.equal(config.name, "gogocash-customer-web");
  assert.equal(config.main, "dist/worker.js");
  assert.equal(config.workers_dev, false);
  assert.equal(config.preview_urls, false);
  assert.equal(config.assets.binding, "ASSETS");
  assert.equal(config.assets.run_worker_first, true);
  assert.equal(config.assets.not_found_handling, "single-page-application");
  assert.match(config.vars.FIREBASE_HELPER_HOST, /\.invalid$/);
  assert.match(config.vars.SHARE_API_HOST, /\.invalid$/);
});

test("validateBaselineWranglerConfig fails closed on routes, account_id, secrets, workers_dev, or preview_urls", () => {
  const base = checkedInWranglerConfig();

  assert.throws(
    () => validateBaselineWranglerConfig({ ...base, workers_dev: true }),
    /workers_dev: false/,
  );
  assert.throws(
    () => validateBaselineWranglerConfig({ ...base, preview_urls: true }),
    /preview_urls: false/,
  );
  assert.throws(
    () => validateBaselineWranglerConfig({ ...base, account_id: "12345" }),
    /forbidden.*account_id/,
  );
  assert.throws(
    () =>
      validateBaselineWranglerConfig({
        ...base,
        routes: [{ pattern: "app.gogocash.co/*" }],
      }),
    /forbidden.*routes/,
  );
  assert.throws(
    () => validateBaselineWranglerConfig({ ...base, secrets: { KEY: "x" } }),
    /forbidden.*secrets/,
  );
});

test("validateProxyHost and resolveDeployProxyVars reject placeholder .invalid and malformed hosts", () => {
  assert.throws(
    () =>
      resolveDeployProxyVars({
        FIREBASE_HELPER_HOST: "auth-helper.example.invalid",
        SHARE_API_HOST: "api-preview.gogocash.co",
      }),
    /placeholder or reserved hostname/,
  );
  assert.throws(
    () =>
      resolveDeployProxyVars({
        FIREBASE_HELPER_HOST: "gogocash-preview.firebaseapp.com",
        SHARE_API_HOST: "share-api.example.invalid",
      }),
    /placeholder or reserved hostname/,
  );
  assert.throws(
    () => resolveDeployProxyVars({}),
    /Missing FIREBASE_HELPER_HOST/,
  );
  assert.throws(
    () => validateProxyHost("FIREBASE_HELPER_HOST", "https://auth.gogocash.co"),
    /\[A-Za-z0-9\.-]/,
  );
  assert.throws(
    () => validateProxyHost("SHARE_API_HOST", "api.gogocash.co:8443"),
    /\[A-Za-z0-9\.-]/,
  );
  assert.throws(
    () => validateProxyHost("SHARE_API_HOST", "127.0.0.1"),
    /not an IP address/,
  );
  assert.throws(
    () => validateProxyHost("SHARE_API_HOST", "localhost"),
    /fully-qualified domain name/,
  );
});

test("resolveDeployProxyVars derives hosts from EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN and https:// EXPO_PUBLIC_API_URL", () => {
  assert.deepEqual(
    resolveDeployProxyVars({
      EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN: "gogocash-preview.firebaseapp.com",
      EXPO_PUBLIC_API_URL: "https://api-preview.gogocash.co",
    }),
    {
      FIREBASE_HELPER_HOST: "gogocash-preview.firebaseapp.com",
      SHARE_API_HOST: "api-preview.gogocash.co",
    },
  );

  assert.throws(
    () => parseShareApiHostFromUrl("http://api-preview.gogocash.co"),
    /must use https:\/\//,
  );
  assert.throws(
    () => parseShareApiHostFromUrl("https://api-preview.gogocash.co/v1"),
    /without path, query, or fragment/,
  );
  assert.throws(
    () => parseShareApiHostFromUrl("https://share-api.example.invalid"),
    /placeholder or reserved hostname/,
  );
});

test("buildDeployDryRunConfig preserves workers_dev=false, preview_urls=false, and zero forbidden keys", () => {
  const base = checkedInWranglerConfig();
  const derived = buildDeployDryRunConfig(base, {
    mainPath: join(PACKAGE_DIR, "dist", "worker.js"),
    assetsDirectory: "/tmp/fixture-assets",
    proxyVars: {
      FIREBASE_HELPER_HOST: "gogocash-preview.firebaseapp.com",
      SHARE_API_HOST: "api-preview.gogocash.co",
    },
  });

  assert.equal(derived.workers_dev, false);
  assert.equal(derived.preview_urls, false);
  assert.equal(derived.assets.directory, "/tmp/fixture-assets");
  assert.deepEqual(derived.vars, {
    FIREBASE_HELPER_HOST: "gogocash-preview.firebaseapp.com",
    SHARE_API_HOST: "api-preview.gogocash.co",
  });
  assert.equal("routes" in derived, false);
  assert.equal("account_id" in derived, false);
});

test("runDeployReadinessCheck fails closed on non-zero wrangler exit and missing emitted bundle", () => {
  assert.throws(
    () =>
      runDeployReadinessCheck({
        packageDir: PACKAGE_DIR,
        wranglerBin: "/usr/bin/true",
        env: {
          FIREBASE_HELPER_HOST: "gogocash-preview.firebaseapp.com",
          SHARE_API_HOST: "api-preview.gogocash.co",
        },
        execWrangler: () => ({
          status: 1,
          stdout: "",
          stderr: "simulated bundle error",
        }),
      }),
    /simulated bundle error/,
  );

  assert.throws(
    () =>
      runDeployReadinessCheck({
        packageDir: PACKAGE_DIR,
        wranglerBin: "/usr/bin/true",
        env: {
          FIREBASE_HELPER_HOST: "gogocash-preview.firebaseapp.com",
          SHARE_API_HOST: "api-preview.gogocash.co",
        },
        execWrangler: ({ configPath }) => {
          const parsed = JSON.parse(readFileSync(configPath, "utf8")) as {
            assets: { directory: string };
          };
          assert.equal(
            existsSync(join(parsed.assets.directory, "index.html")),
            true,
          );
          return { status: 0, stdout: "ok", stderr: "" };
        },
      }),
    /without emitting/,
  );

  const ok = runDeployReadinessCheck({
    packageDir: PACKAGE_DIR,
    wranglerBin: "/usr/bin/true",
    env: {
      FIREBASE_HELPER_HOST: "gogocash-preview.firebaseapp.com",
      SHARE_API_HOST: "api-preview.gogocash.co",
    },
    execWrangler: ({ outDir }) => {
      writeFileSync(join(outDir, "worker.js"), "export default {};\n", "utf8");
      return { status: 0, stdout: "--dry-run: exiting now.", stderr: "" };
    },
  });
  assert.equal(ok.usedFixtureAssets, true);
  assert.equal(ok.bundledBytes > 0, true);
});

test("wrangler deploy --dry-run bundles dist/worker.js with concrete preview hosts and temp fixture assets", (t) => {
  const wranglerBin = resolveWranglerCommand(PACKAGE_DIR);
  if (!wranglerBin) {
    t.skip("wrangler CLI is not installed in this environment");
    return;
  }

  const result = runDeployReadinessCheck({
    packageDir: PACKAGE_DIR,
    wranglerBin,
    env: {
      FIREBASE_HELPER_HOST: "gogocash-preview.firebaseapp.com",
      SHARE_API_HOST: "api-preview.gogocash.co",
    },
  });

  assert.equal(result.usedFixtureAssets, true);
  assert.equal(result.bundledBytes > 1000, true);
  assert.equal(result.bundledBytes <= MAX_WORKER_BUNDLE_BYTES, true);
  assert.deepEqual(result.proxyVars, {
    FIREBASE_HELPER_HOST: "gogocash-preview.firebaseapp.com",
    SHARE_API_HOST: "api-preview.gogocash.co",
  });
});
