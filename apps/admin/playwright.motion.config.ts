import { randomBytes } from "node:crypto";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

import type { WidthHarnessOptions } from "./e2e/width-harness/fixtures";
import { WIDTH_AUTH_FILE } from "./e2e/width-harness/global-setup";
import { MOTION_PROJECTS } from "./e2e/width-harness/motion";
import { WIDTH_HARNESS_VIEWPORTS } from "./e2e/width-harness/model";
import widthConfig from "./playwright.width.config";
import { HARNESS_DESIGN_MIX } from "./e2e/width-harness/routes";

/**
 * Local motion proof (#5709 M6): `npm run test:motion`.
 *
 * The width harness's mock admin (both API URLs blank, design mix all),
 * at 390 and 1280, light only. The measuring context keeps
 * `prefers-reduced-motion: no-preference`. Each test opens a second context
 * at `reduce` and compares settled screenshots. Workers stay at 1 because
 * the toast proof writes one in-memory search rule.
 *
 * Not in CI. Wiring it is a `.depot/**` change, which the founder merges.
 * The step is `npm run test:motion -w gogocash-admin` against this mock admin.
 */

const PORT = Number(process.env.MOTION_HARNESS_PORT || 3117);
const BASE_URL = process.env.MOTION_HARNESS_URL || `http://localhost:${PORT}`;

const MOTION_VIEWPORTS = WIDTH_HARNESS_VIEWPORTS.filter((viewport) =>
  (MOTION_PROJECTS as readonly string[]).includes(String(viewport.width)),
);

export default defineConfig<WidthHarnessOptions>({
  ...widthConfig,
  testMatch: /motion-proof\.spec\.ts$/,
  outputDir: "test-results/motion-proof",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    ...widthConfig.use,
    baseURL: BASE_URL,
    storageState: WIDTH_AUTH_FILE,
    // The width harness measures boxes where they stop. This proof measures
    // the motion, and opens its own reduced-motion context for the compare.
    reducedMotion: "no-preference",
    trace: "off",
  },
  projects: MOTION_VIEWPORTS.map((viewport) => ({
    name: String(viewport.width),
    use: {
      ...devices["Desktop Chrome"],
      viewport: { width: viewport.width, height: viewport.height },
      colorScheme: "light",
      theme: "light",
    },
  })),
  globalSetup: path.join(__dirname, "e2e/width-harness/global-setup.ts"),
  ...(process.env.MOTION_HARNESS_URL
    ? { webServer: undefined }
    : {
        webServer: {
          command: `npm run dev -- -p ${PORT}`,
          url: `${BASE_URL}/signin`,
          timeout: 240_000,
          reuseExistingServer: false,
          env: {
            NEXT_PUBLIC_API_URL: "",
            API_URL: "",
            NEXT_PUBLIC_ADMIN_DESIGN_MIX: HARNESS_DESIGN_MIX,
            NEXTAUTH_URL: BASE_URL,
            NEXTAUTH_SECRET:
              process.env.NEXTAUTH_SECRET ?? randomBytes(32).toString("hex"),
            NEXT_TELEMETRY_DISABLED: "1",
          },
        },
      }),
});

/** The project names a full run must include. Read by the config pin. */
export const MOTION_CONFIG_PROJECTS = MOTION_PROJECTS;
