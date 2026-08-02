#!/usr/bin/env node
/**
 * PH-3.1 — executable entrypoint for `npm run analytics:posthog:apply`.
 *
 * Mutates the live PostHog project: creates/updates Actions, Cohorts,
 * Insights, Dashboards, and posthog-synced Alerts to match `manifest.ts`.
 * Refuses to run unless `CONFIRM_POSTHOG_APPLY=1` and an exact project-id
 * confirmation are set (see `env.ts`).
 *
 * Usage:
 *   POSTHOG_PERSONAL_API_KEY=... POSTHOG_PROJECT_ID=... \
 *   CONFIRM_POSTHOG_APPLY=1 CONFIRM_POSTHOG_PROJECT_ID=... \
 *     npm run analytics:posthog:apply
 */

import { runApply } from "./apply-cli.ts";

runApply(process.env).then(
  (report) => {
    process.stdout.write(report);
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`analytics:posthog:apply failed: ${message}\n`);
    process.exitCode = 1;
  },
);
