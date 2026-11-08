import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

import type { WidthHarnessOptions } from "./e2e/width-harness/fixtures";
import { WIDTH_HARNESS_THEMES } from "./e2e/width-harness/model";
import widthConfig from "./playwright.width.config";

/**
 * The kit DataTable at 1024, 1280 and 1440 (#5707 UX review, P1-1 and P2-9):
 * `npm run test:e2e:table-fit`. The width harness's own MOCK admin, sign-in
 * and server (playwright.width.config.ts), with one project per width and
 * theme. Not in CI yet, like the harness.
 */
export default defineConfig<WidthHarnessOptions>({
  ...widthConfig,
  testMatch: /table-fit\.spec\.ts$/,
  outputDir: "test-results/table-fit",
  reporter: [["list"]],
  // 1280 and 1440, the review's widths; 1024, where every one of these tables
  // scrolls sideways, so the pins are measured while they hold.
  projects: [
    { width: 1024, height: 768 },
    { width: 1280, height: 800 },
    { width: 1440, height: 900 },
  ].flatMap((viewport) =>
    WIDTH_HARNESS_THEMES.map((theme) => ({
      name: `fit-${viewport.width}-${theme}`,
      use: {
        ...devices["Desktop Chrome"],
        viewport,
        colorScheme: theme,
        theme,
      },
    })),
  ),
  globalSetup: path.join(__dirname, "e2e/width-harness/global-setup.ts"),
});
