import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const repoRoot = path.resolve(__dirname, "../..");
const seedPath =
  process.env.E2E_SEED_OUT ?? path.join(repoRoot, ".e2e/seed.json");
const commerceCheckoutWebKitSpec = /commerce-checkout-webkit\.spec\.ts/;
// Customer web screenshot checks (#3358). They need a served web export with an
// env-manifest.json and compare against Linux baselines, so they run only in
// the visual-* projects: the advisory preview lane and
// apps/app/scripts/visual-screens.sh name those, and the local harness
// (scripts/e2e-run-tests.sh) runs the backend-* projects, which skip them.
const visualScreensSpec = /visual-screens\.spec\.ts/;
// Window-width checks around the 1024 dp desktop line (slice 1.0 of
// knowledge/surfaces/foldable-dual-pane.md). They run against account fixtures
// and the shipped design, not a backend, so only the desktop-line project runs
// them, and that project exists only when MOBILE_PLAYWRIGHT_ACCOUNT_DATA_SOURCE=
// fixtures says the web server is on fixtures. A run that does not say so (the
// default, the preview job, scripts/e2e-run-tests.sh, a bare `playwright test`)
// never picks the specs up. The server also needs EXPO_PUBLIC_DESIGN_MIX=
// (empty), the shipped design. The desktop-line-setup project checks both once,
// before any width check, and when it fails the width checks do not run.
const desktopLineSpecs = /desktop-line-.*\.spec\.ts/;
const desktopLineSetupSpec = /desktop-line-setup\.spec\.ts/;
const accountDataSource =
  process.env.MOBILE_PLAYWRIGHT_ACCOUNT_DATA_SOURCE ?? "backend";
const onFixtures = accountDataSource === "fixtures";
// The setting is the data source of the web server this config starts, and that
// server is one for every project. Pointed at fixtures it no longer answers the
// backend projects' requests, so a green backend check would say nothing about
// the backend: they sit out instead of running against it. With
// MOBILE_PLAYWRIGHT_NO_SERVER the server is someone else's, the setting says
// nothing about it, and the backend projects run as before.
const needsBackend =
  onFixtures && !process.env.MOBILE_PLAYWRIGHT_NO_SERVER ? [/.*/] : [];
// The specs resize the window themselves; this is only the first size.
const desktopLineUse = {
  ...devices["Desktop Chrome"],
  viewport: { width: 1024, height: 900 },
};
const desktopLineProjects = onFixtures
  ? [
      {
        // One check of the web server's settings (desktop-line-setup.spec.ts).
        // It is a project of its own because Playwright replaces a worker after
        // every failed test: a check inside the width checks would wait out its
        // timeout again for each of them. A wrong server does not fix itself, so
        // it is not retried either.
        name: "desktop-line-setup",
        testMatch: [desktopLineSetupSpec],
        retries: 0,
        use: desktopLineUse,
      },
      {
        name: "desktop-line",
        testMatch: [desktopLineSpecs],
        testIgnore: [desktopLineSetupSpec],
        dependencies: ["desktop-line-setup"],
        use: desktopLineUse,
      },
    ]
  : [];

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: process.env.MOBILE_PLAYWRIGHT_BASE_URL ?? "http://localhost:8081",
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "backend-desktop",
      testIgnore: [
        /design-parity\.spec\.ts/,
        commerceCheckoutWebKitSpec,
        visualScreensSpec,
        desktopLineSpecs,
        ...needsBackend,
      ],
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 2048, height: 1005 },
      },
    },
    {
      name: "backend-mobile",
      testIgnore: [
        /design-parity\.spec\.ts/,
        commerceCheckoutWebKitSpec,
        visualScreensSpec,
        desktopLineSpecs,
        ...needsBackend,
      ],
      use: { ...devices["iPhone 12"] },
    },
    ...desktopLineProjects,
    {
      name: "design-parity-desktop",
      testMatch: [/design-parity\.spec\.ts/],
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 2048, height: 1005 },
      },
    },
    {
      name: "design-parity-mobile",
      testMatch: [/design-parity\.spec\.ts/],
      use: { ...devices["iPhone 12"] },
    },
    {
      name: "visual-desktop",
      testMatch: [visualScreensSpec],
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 2048, height: 1005 },
      },
    },
    {
      name: "visual-mobile",
      testMatch: [visualScreensSpec],
      use: { ...devices["iPhone 12"] },
    },
    {
      name: "commerce-checkout-webkit",
      testMatch: [commerceCheckoutWebKitSpec],
      use: {
        ...devices["Desktop Safari"],
        viewport: { width: 1280, height: 800 },
      },
    },
  ],
  ...(process.env.MOBILE_PLAYWRIGHT_NO_SERVER
    ? {}
    : {
        webServer: {
          command: "npm run web -- --port 8081 --non-interactive",
          url: "http://127.0.0.1:8081",
          timeout: 180_000,
          reuseExistingServer: !process.env.CI,
          env: {
            EXPO_PUBLIC_API_URL:
              process.env.E2E_API_URL ?? "http://localhost:8080",
            EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: accountDataSource,
            EXPO_PUBLIC_FRONTEND_URL:
              process.env.MOBILE_PLAYWRIGHT_BASE_URL ?? "http://localhost:8081",
            EXPO_PUBLIC_APP_ENV: "development",
            // Builds default to the new design (owner, 2026-10-23), but these
            // specs assert the old design's test IDs. Pin it like the vitest
            // configs; set EXPO_PUBLIC_DESIGN_MIX to run them against the new one.
            EXPO_PUBLIC_DESIGN_MIX: process.env.EXPO_PUBLIC_DESIGN_MIX ?? "none",
          },
        },
      }),
  metadata: { seedPath },
});
