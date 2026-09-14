/**
 * PH-3.1 — referential-integrity checks over the manifest, run before any
 * `plan`/`apply` I/O. A dashboard or alert pointing at a typo'd insight key
 * would otherwise fail silently at PostHog's API (or worse, "succeed" by
 * creating a dashboard with no tiles) — this turns that into a loud,
 * human-readable error list at the very start of the run.
 */

import type { PosthogManifest } from "./types.ts";

function findDuplicateKeys(kind: string, keys: string[]): string[] {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) dupes.add(key);
    seen.add(key);
  }
  return [...dupes].map((key) => `${kind} key "${key}" is used more than once`);
}

export function validateManifest(manifest: PosthogManifest): string[] {
  const errors: string[] = [];

  errors.push(...findDuplicateKeys("action", manifest.actions.map((a) => a.key)));
  errors.push(...findDuplicateKeys("cohort", manifest.cohorts.map((c) => c.key)));
  errors.push(...findDuplicateKeys("insight", manifest.insights.map((i) => i.key)));
  errors.push(...findDuplicateKeys("dashboard", manifest.dashboards.map((d) => d.key)));
  errors.push(...findDuplicateKeys("alert", manifest.alerts.map((a) => a.key)));

  const actionKeys = new Set(manifest.actions.map((a) => a.key));
  const cohortKeys = new Set(manifest.cohorts.map((c) => c.key));
  const insightKeys = new Set(manifest.insights.map((i) => i.key));

  for (const insight of manifest.insights) {
    for (const series of insight.series) {
      if (series.kind === "action" && !actionKeys.has(series.ref)) {
        errors.push(`insight "${insight.key}" references unknown action "${series.ref}"`);
      }

      // `sum` and the property it sums only mean anything together. PostHog
      // given a `sum` with no property quietly counts the events instead — the
      // tile renders, the number looks plausible, and it answers "how many"
      // under a label that says "how much". The mirror case is just as quiet: a
      // property named beside a counting math is ignored outright, so the
      // manifest would state an intent the dashboard never carries out.
      if (series.math === "sum" && !series.mathProperty) {
        errors.push(`insight "${insight.key}" sums with math "sum" but names no mathProperty`);
      }
      if (series.mathProperty && series.math !== "sum") {
        errors.push(
          `insight "${insight.key}" names mathProperty "${series.mathProperty}" but its math is "${series.math ?? "total"}", which ignores it`,
        );
      }
    }

    // A retention insight without config would throw deep inside translate,
    // mid-apply, after earlier entities have already been written.
    if (insight.kind === "retention" && !insight.retention) {
      errors.push(`insight "${insight.key}" has kind "retention" but no retention config`);
    }

    for (const property of insight.properties ?? []) {
      if (property.type === "cohort" && !cohortKeys.has(property.value)) {
        errors.push(`insight "${insight.key}" filters on unknown cohort "${property.value}"`);
      }
    }
  }

  for (const dashboard of manifest.dashboards) {
    for (const insightKey of dashboard.insightKeys) {
      if (!insightKeys.has(insightKey)) {
        errors.push(`dashboard "${dashboard.key}" references unknown insight "${insightKey}"`);
      }
    }
  }

  // Project config binds real, global project settings — a dangling action ref
  // here would throw mid-apply, after entities were already written.
  for (const [slot, entity] of Object.entries(
    manifest.projectConfig?.customerAnalytics ?? {},
  )) {
    if (entity && entity.kind === "action" && !actionKeys.has(entity.ref)) {
      errors.push(`project config "${slot}" references unknown action "${entity.ref}"`);
    }
  }

  for (const alert of manifest.alerts) {
    if (alert.syncTarget !== "posthog") continue;
    // Checked before insightKey and without a `continue`: an alert missing both
    // should report both in one run, not surface the second only after the
    // first is fixed.
    if (!alert.subscribers || alert.subscribers.length === 0) {
      errors.push(
        `alert "${alert.key}" has syncTarget "posthog" but no subscribers — it would fire and notify nobody`,
      );
    }
    if (!alert.insightKey) {
      errors.push(`alert "${alert.key}" has syncTarget "posthog" but no insightKey`);
      continue;
    }
    if (!insightKeys.has(alert.insightKey)) {
      errors.push(`alert "${alert.key}" references unknown insight "${alert.insightKey}"`);
    }
  }

  return errors;
}
