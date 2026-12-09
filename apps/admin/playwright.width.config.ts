import { randomBytes } from "node:crypto";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

import type { WidthHarnessOptions } from "./e2e/width-harness/fixtures";
import { WIDTH_AUTH_FILE } from "./e2e/width-harness/global-setup";
import {
  WIDTH_HARNESS_THEMES,
  WIDTH_HARNESS_VIEWPORTS,
} from "./e2e/width-harness/model";
import { HARNESS_DESIGN_MIX } from "./e2e/width-harness/routes";

/**
 * The admin redesign width harness (#5705 S8): `npm run test:e2e:width`.
 *
 * It starts the admin in MOCK mode with every redesign piece on, signs in to
 * the mock, and visits every built redesign route at 6 widths in 2 themes.
 * Both API URLs are set empty, which an `.env.local` cannot override:
 * `NEXT_PUBLIC_API_URL` (the browser's, and the mock-mode switch) and
 * `API_URL` (the server's, which `resolveAdminRuntimeApiUrl` prefers on the
 * server). The global setup refuses to run when the mock banner is missing, so
 * the harness never clicks through a real API.
 *
 * Set WIDTH_HARNESS_URL to measure a mock admin that is already running (for
 * example `next start` on a mock build). That server must have BOTH API URLs
 * unset: the banner shows only `NEXT_PUBLIC_API_URL`, and a production-mode
 * server with `API_URL` set sends the mock sign-in to that API. It must also
 * be built with `NEXT_PUBLIC_ADMIN_DESIGN_MIX` set to `HARNESS_DESIGN_MIX`
 * (`all,edit-quest`), since the mix is fixed at build time: a build with
 * `all` alone draws the classic Edit quest page, which a piece turns on only
 * by name, so `/quest/q_open_2026_06/edit` would be measured as the wrong page.
 *
 * Not in CI yet: wiring it into a workflow is a `.depot/**` change, which the
 * founder merges.
 */

const PORT = Number(process.env.WIDTH_HARNESS_PORT || 3105);
const BASE_URL = process.env.WIDTH_HARNESS_URL || `http://localhost:${PORT}`;

export default defineConfig<WidthHarnessOptions>({
  testDir: "./e2e/width-harness",
  testMatch: /(width-harness|phone-top)\.spec\.ts$/,
  outputDir: "test-results/width-harness",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // A baseline: a failure is a finding, not a flake to hide.
  retries: 0,
  workers: Number(process.env.WIDTH_HARNESS_WORKERS ?? 3),
  // `next dev` compiles each route on its first visit.
  timeout: 240_000,
  expect: { timeout: 10_000 },
  reporter: [
    ["list"],
    [
      path.join(__dirname, "e2e/width-harness/baseline-reporter.ts"),
      { outputDir: path.join(__dirname, "test-results/width-harness-report") },
    ],
  ],
  globalSetup: path.join(__dirname, "e2e/width-harness/global-setup.ts"),
  use: {
    baseURL: BASE_URL,
    storageState: WIDTH_AUTH_FILE,
    navigationTimeout: 180_000,
    // Boxes are measured where they stop, not mid-slide.
    reducedMotion: "reduce",
    trace: "off",
  },
  // A full baseline is every page in each of these (WIDTH_HARNESS_PROJECTS).
  projects: WIDTH_HARNESS_VIEWPORTS.flatMap((viewport) =>
    WIDTH_HARNESS_THEMES.map((theme) => ({
      name: `${viewport.width}-${theme}`,
      use: {
        ...devices["Desktop Chrome"],
        viewport,
        colorScheme: theme,
        theme,
      },
    })),
  ),
  ...(process.env.WIDTH_HARNESS_URL
    ? {}
    : {
        webServer: {
          command: `npm run dev -- -p ${PORT}`,
          url: `${BASE_URL}/signin`,
          timeout: 240_000,
          // Never borrow a server already on the port: its env is unknown, and
          // a second run sharing one broke the first run's sessions. Point
          // WIDTH_HARNESS_URL at a running mock admin to reuse one on purpose.
          reuseExistingServer: false,
          env: {
            NEXT_PUBLIC_API_URL: "",
            API_URL: "",
            NEXT_PUBLIC_ADMIN_DESIGN_MIX: HARNESS_DESIGN_MIX,
            NEXTAUTH_URL: BASE_URL,
            // A throwaway session key for this one local server.
            NEXTAUTH_SECRET:
              process.env.NEXTAUTH_SECRET ?? randomBytes(32).toString("hex"),
            NEXT_TELEMETRY_DISABLED: "1",
          },
        },
      }),
});
