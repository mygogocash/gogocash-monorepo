import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

import { AXE_PROJECTS, AXE_VIEWPORTS } from "./e2e/width-harness/axe";
import type { WidthHarnessOptions } from "./e2e/width-harness/fixtures";
import { WIDTH_HARNESS_THEMES } from "./e2e/width-harness/model";
import widthConfig from "./playwright.width.config";

/**
 * Playwright axe sweep over every built redesign route (#5708 S19):
 * `npm run test:axe`. The width harness's mock admin, sign-in and theme
 * switch (playwright.width.config.ts), at 390 and 1280 in light and dark.
 *
 * Not in CI yet. Wiring it is a `.depot/**` change, which the founder merges.
 * `AXE_PLANT_UNNAMED=1` plants a nameless icon button on each visited page so
 * that page fails; `test:axe` does not set it.
 */

export default defineConfig<WidthHarnessOptions>({
  ...widthConfig,
  testMatch: /axe-sweep\.spec\.ts$/,
  outputDir: "test-results/axe-sweep",
  reporter: [
    ["list"],
    [
      path.join(__dirname, "e2e/width-harness/axe-reporter.ts"),
      { outputDir: path.join(__dirname, "test-results/axe-sweep-report") },
    ],
  ],
  projects: AXE_VIEWPORTS.flatMap((viewport) =>
    WIDTH_HARNESS_THEMES.map((theme) => ({
      name: `${viewport.width}-${theme}`,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: viewport.width, height: viewport.height },
        colorScheme: theme,
        theme,
      },
    })),
  ),
  globalSetup: path.join(__dirname, "e2e/width-harness/global-setup.ts"),
});

/** The project names a full run must include. Read by the config pin. */
export const AXE_CONFIG_PROJECTS = AXE_PROJECTS;
