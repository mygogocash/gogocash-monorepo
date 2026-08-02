#!/usr/bin/env node
/**
 * PH-3.1 — executable entrypoint for `npm run analytics:posthog:plan`.
 *
 * Read-only: fetches the live PostHog project and prints a drift report
 * against `manifest.ts`. Never mutates anything and never prints secret
 * values (see `plan-cli.ts` / `plan.ts` for why that's structurally true,
 * not just a convention here).
 *
 * Usage:
 *   POSTHOG_PERSONAL_API_KEY=... POSTHOG_PROJECT_ID=... npm run analytics:posthog:plan
 */

import { runPlan } from "./plan-cli.ts";

runPlan(process.env).then(
  (report) => {
    process.stdout.write(report);
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`analytics:posthog:plan failed: ${message}\n`);
    process.exitCode = 1;
  },
);
