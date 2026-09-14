/**
 * PH-3.1 — testable core of `npm run analytics:posthog:plan`.
 *
 * Kept separate from the executable entrypoint (`plan.ts` in this directory)
 * so `plan-cli.test.ts` can inject a fixture manifest and a mocked `fetch`
 * without spawning a process or touching `process.env`/stdout directly.
 */

import { loadPostHogCredentials, resolveAlertSubscriberIds, type EnvLike } from "../env.ts";
import { PostHogClient } from "../posthog-client.ts";
import { buildPlan, computePlanDigest, formatPlanReport } from "../plan.ts";
import { MANIFEST } from "../manifest.ts";
import { validateManifest } from "../validate.ts";
import type { PosthogManifest } from "../types.ts";

export interface RunPlanOptions {
  manifest?: PosthogManifest;
  fetchImpl?: typeof fetch;
}

/**
 * Loads credentials, validates the manifest, diffs it against the live project,
 * and returns a human-readable report ending in the digest that
 * `analytics:posthog:apply` demands back (see `assertPlanDigestConfirmed`).
 * Reading this report and carrying its digest forward is what stands in for
 * the reviewer approval Depot CI cannot enforce.
 */
export async function runPlan(env: EnvLike, options: RunPlanOptions = {}): Promise<string> {
  const manifest = options.manifest ?? MANIFEST;

  const validationErrors = validateManifest(manifest);
  if (validationErrors.length > 0) {
    throw new Error(`Manifest is invalid:\n${validationErrors.join("\n")}`);
  }

  // Resolved before credentials and before any I/O: a missing subscriber id is
  // a config error, and failing on it here keeps plan and apply symmetrical.
  const subscriberIdsByLabel = resolveAlertSubscriberIds(
    env,
    manifest.alerts
      .filter((alert) => alert.syncTarget === "posthog")
      .flatMap((alert) => alert.subscribers ?? []),
  );

  const credentials = loadPostHogCredentials(env);
  const client = new PostHogClient({
    apiKey: credentials.apiKey,
    projectId: credentials.projectId,
    ...(credentials.host ? { host: credentials.host } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  const plan = await buildPlan(manifest, client, subscriberIdsByLabel);
  return `${formatPlanReport(plan)}\nCONFIRM_POSTHOG_PLAN_DIGEST: ${computePlanDigest(plan)}\n`;
}
