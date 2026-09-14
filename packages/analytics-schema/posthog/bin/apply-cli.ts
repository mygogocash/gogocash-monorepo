/**
 * PH-3.1 — testable core of `npm run analytics:posthog:apply`.
 *
 * Kept separate from the executable entrypoint (`apply.ts` in this
 * directory) so `apply-cli.test.ts` can inject a fixture manifest and a
 * mocked `fetch` without spawning a process, and so the `CONFIRM_POSTHOG_APPLY`
 * gate is exercised as plain logic rather than a process-exit-code test.
 */

import {
  assertApplyConfirmed,
  assertPlanDigestConfirmed,
  loadPostHogCredentials,
  resolveAlertSubscriberIds,
  type EnvLike,
} from "../env.ts";
import { PostHogClient } from "../posthog-client.ts";
import { applyManifest, type ApplyResult, type EntityApplyResult } from "../apply.ts";
import { buildPlan, computePlanDigest } from "../plan.ts";
import { validateManifest } from "../validate.ts";
import { MANIFEST } from "../manifest.ts";
import type { PosthogManifest } from "../types.ts";

export interface RunApplyOptions {
  manifest?: PosthogManifest;
  fetchImpl?: typeof fetch;
}

function formatEntitySection(title: string, entries: EntityApplyResult[]): string {
  if (entries.length === 0) return `${title}: (none)\n`;
  const lines = entries.map((entry) => `  - [${entry.action}] "${entry.key}" (id: ${entry.id})`);
  return `${title}:\n${lines.join("\n")}\n`;
}

/** Field/id-only by construction — never has raw entity payloads or credentials to print. */
function formatApplyReport(result: ApplyResult): string {
  return [
    formatEntitySection("Actions", result.actions),
    formatEntitySection("Cohorts", result.cohorts),
    formatEntitySection("Insights", result.insights),
    formatEntitySection("Dashboards", result.dashboards),
    formatEntitySection("Alerts", result.alerts),
  ].join("\n");
}

/**
 * Enforces the `CONFIRM_POSTHOG_APPLY=1` gate before any network call, then
 * re-derives the plan and enforces `CONFIRM_POSTHOG_PLAN_DIGEST` against it
 * before the first write, then applies the manifest (create/update/noop,
 * dependency-ordered) and returns a human-readable summary.
 *
 * The digest is recomputed HERE rather than compared in the CI workflow so
 * that the state the operator confirmed and the state being mutated are read
 * by the same process — a workflow-level check would leave a window in which
 * the project could move between verification and the first write.
 */
export async function runApply(env: EnvLike, options: RunApplyOptions = {}): Promise<string> {
  assertApplyConfirmed(env);

  const manifest = options.manifest ?? MANIFEST;

  // `applyManifest` validates too, but the digest plan now runs first and a
  // duplicate key would surface there as an opaque crash mid-fetch instead of
  // the named validation error, after the network had already been touched.
  const validationErrors = validateManifest(manifest);
  if (validationErrors.length > 0) {
    throw new Error(`Manifest is invalid:\n${validationErrors.join("\n")}`);
  }

  // Resolved up front, before credentials and before the first write: a
  // mid-loop throw would leave some alerts created and the rest untouched.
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

  // Read-only: `buildPlan` issues GETs only, so a refusal below cannot have
  // left a partial mutation behind.
  const plan = await buildPlan(manifest, client, subscriberIdsByLabel);
  assertPlanDigestConfirmed(env, computePlanDigest(plan));

  const result = await applyManifest(manifest, client, subscriberIdsByLabel);
  return formatApplyReport(result);
}
