process.env.E2E_TELEMETRY_DISABLED = "1";

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createOpenAI } from "@ai-sdk/openai";
import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(here, ".env");
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

process.env.E2E_TELEMETRY_DISABLED = "1";

const appUrl = process.env.E2E_APP_URL ?? "http://localhost:8081";
const modelKey = process.env.E2E_MODEL_API_KEY?.trim();
const modelId = process.env.E2E_MODEL_ID?.trim() || "gpt-4o-mini";

const openai = modelKey
  ? createOpenAI({ apiKey: modelKey })
  : undefined;

const agentContext = [
  "You are testing GoGoCash customer web on a local e2e stack at localhost:8081.",
  "The member is already signed in via a seeded low-privilege JWT in localStorage.",
  "Never open /admin, never look for admin credentials, never use Cloudflare Access.",
  "Copy is English. Seeded brand is 'E2E Test Brand'. Seeded quest banner is 'E2E Quest'.",
  "Do not withdraw cash. Do not change the seeded Kasikorn payout method.",
  "Stay on customer-web routes: /favorite, /shops, /quest, /method, /method/create, /missing-orders, /referral.",
].join(" ");

export default {
  projectId: "gogocash-e2e-ai-pilot",
  timeout: 180_000,
  retries: 0,
  workers: 1,
  output: ".e2e",
  reporters: ["list", "markdown"],
  tests: ["tests/**/*.e2e.ts"],
  cache: "read-write",
  targets: [
    {
      name: "web",
      engine: web({
        browser: "chromium",
        locale: "en-US",
        timezoneId: "Asia/Bangkok",
        viewport: { width: 1440, height: 900 },
        testIdAttribute: "data-testid",
      }),
      app: {
        url: appUrl,
        environment: "test",
        identity: "gogocash-customer-web-e2e-local",
      },
    },
  ],
  ...(openai
    ? {
        agents: {
          default: {
            model: openai(modelId),
            context: agentContext,
          },
        },
      }
    : {}),
} satisfies E2EConfig;
