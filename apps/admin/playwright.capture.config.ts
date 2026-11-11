import { randomBytes } from "node:crypto";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

import {
  CAPTURE_PROJECTS,
  captureHarnessBaseUrl,
} from "./e2e/width-harness/capture";
import type { WidthHarnessOptions } from "./e2e/width-harness/fixtures";
import { WIDTH_AUTH_FILE } from "./e2e/width-harness/global-setup";
import {
  WIDTH_HARNESS_VIEWPORTS,
  type HarnessTheme,
} from "./e2e/width-harness/model";
import widthConfig from "./playwright.width.config";

/**
 * Local masked screenshot check (#5710 E4): `npm run test:capture`.
 *
 * The width harness's mock admin (both API URLs blank, design mix all) and its
 * mock sign-in, with a page that has planted personal data. It opens Report this
 * problem, presses Add a screenshot, and judges the picture it makes: the
 * planted words were never drawn, the covered boxes are solid, and nothing was
 * sent until Send. One phone in dark mode and one desktop in light.
 *
 * Not in CI. Wiring it is a `.depot/**` change, which the founder merges.
 * Set CAPTURE_HARNESS_URL to use a mock admin that is already running on this
 * machine (it must have BOTH API URLs unset, as for the width harness, and
 * NEXT_PUBLIC_ENABLE_MASKED_CAPTURE=1). Any other host is refused.
 */

const PORT = Number(process.env.CAPTURE_HARNESS_PORT || 3127);
const BASE_URL = captureHarnessBaseUrl(process.env.CAPTURE_HARNESS_URL, PORT);

const VIEWPORT = (width: number) => {
  const found = WIDTH_HARNESS_VIEWPORTS.find(
    (viewport) => viewport.width === width,
  );
  if (!found) throw new Error(`The width harness has no ${width}px viewport.`);
  return found;
};

export default defineConfig<WidthHarnessOptions>({
  ...widthConfig,
  testMatch: /masked-capture\.spec\.ts$/,
  outputDir: "test-results/masked-capture",
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: [["list"]],
  use: {
    ...widthConfig.use,
    baseURL: BASE_URL,
    storageState: WIDTH_AUTH_FILE,
    trace: "off",
  },
  projects: CAPTURE_PROJECTS.map((name) => {
    const [width, theme] = name.split("-") as [string, HarnessTheme];
    return {
      name,
      use: {
        ...devices["Desktop Chrome"],
        viewport: VIEWPORT(Number(width)),
        colorScheme: theme,
        theme,
      },
    };
  }),
  globalSetup: path.join(__dirname, "e2e/width-harness/global-setup.ts"),
  ...(process.env.CAPTURE_HARNESS_URL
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
            NEXT_PUBLIC_ADMIN_DESIGN_MIX: "all",
            // The capture is off unless the build says exactly "1".
            NEXT_PUBLIC_ENABLE_MASKED_CAPTURE: "1",
            NEXTAUTH_URL: BASE_URL,
            NEXTAUTH_SECRET:
              process.env.NEXTAUTH_SECRET ?? randomBytes(32).toString("hex"),
            NEXT_TELEMETRY_DISABLED: "1",
          },
        },
      }),
});

/** The project names a full run must include. Read by the config pin. */
export const CAPTURE_CONFIG_PROJECTS = CAPTURE_PROJECTS;
