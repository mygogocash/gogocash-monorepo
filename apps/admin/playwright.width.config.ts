import { randomBytes } from "node:crypto";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

import type { WidthHarnessOptions } from "./e2e/width-harness/fixtures";
import { WIDTH_AUTH_FILE } from "./e2e/width-harness/global-setup";

/**
 * The admin redesign width harness (#5705 S8): `npm run test:e2e:width`.
 *
 * It starts the admin in MOCK mode (NEXT_PUBLIC_API_URL set empty, which an
 * `.env.local` cannot override) with every redesign piece on, signs in to the
 * mock, and visits every built redesign route at 4 widths in 2 themes. The
 * global setup refuses to run when the mock banner is missing, so the harness
 * never clicks through a real API. Set WIDTH_HARNESS_URL to measure a mock
 * admin that is already running (for example `next start` on a mock build).
 *
 * Not in CI yet: wiring it into a workflow is a `.depot/**` change, which the
 * founder merges.
 */

const PORT = Number(process.env.WIDTH_HARNESS_PORT ?? 3105);
const BASE_URL = process.env.WIDTH_HARNESS_URL ?? `http://localhost:${PORT}`;

const WIDTHS = [
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
] as const;
const THEMES = ["light", "dark"] as const;

export default defineConfig<WidthHarnessOptions>({
  testDir: "./e2e/width-harness",
  testMatch: /width-harness\.spec\.ts$/,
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
  projects: WIDTHS.flatMap((viewport) =>
    THEMES.map((theme) => ({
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
            NEXT_PUBLIC_ADMIN_DESIGN_MIX: "all",
            NEXTAUTH_URL: BASE_URL,
            // A throwaway session key for this one local server.
            NEXTAUTH_SECRET:
              process.env.NEXTAUTH_SECRET ?? randomBytes(32).toString("hex"),
            NEXT_TELEMETRY_DISABLED: "1",
          },
        },
      }),
});
