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
  loadPostHogCredentials,
  resolveAlertSubscriberIds,
  type EnvLike,
} from "../env.ts";
import { PostHogClient } from "../posthog-client.ts";
import { applyManifest, type ApplyResult, type EntityApplyResult } from "../apply.ts";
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
 * applies the manifest (create/update/noop, dependency-ordered) and returns
 * a human-readable summary.
 */
export async function runApply(env: EnvLike, options: RunApplyOptions = {}): Promise<string> {
  assertApplyConfirmed(env);

  const manifest = options.manifest ?? MANIFEST;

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

  const result = await applyManifest(manifest, client, subscriberIdsByLabel);
  return formatApplyReport(result);
}
