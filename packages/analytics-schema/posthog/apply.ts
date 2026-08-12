/**
 * PH-3.1 — `npm run analytics:posthog:apply`: authenticated, idempotent
 * updates against the live PostHog project.
 *
 * Dependency order matters and is fixed here, not left to caller discretion:
 *   1. Actions   (no dependencies)
 *   2. Cohorts   (no dependencies on the other kinds)
 *   3. Insights  (series may reference an Action — needs its real id)
 *   4. Dashboards (no dependencies to *create*, but...)
 *   5. Set each insight's aggregated dashboard memberships (needs both ids)
 *   6. Alerts    (posthog-synced only — needs the underlying Insight's real id)
 *
 * Idempotency: every create/update decision is `diffEntities`'s output
 * (`diff.ts`), matched by live PostHog *name*. Re-running `applyManifest`
 * against a project already in the desired state issues zero POST/PATCH
 * calls for the diffed fields — see `apply.test.ts`'s "fully idempotent"
 * case. The one deliberate exception is dashboard membership (step 5):
 * it PATCHes the insight's `dashboards` list on every run rather than first
 * reading the insight's current memberships to check — harmless (PostHog treats
 * setting the same list as a no-op) but not diff-checked; a future pass
 * could read-before-write there too.
 */

import { diffEntities, type DesiredEntity, type RemoteEntity } from "./diff.ts";
import type { PostHogClient } from "./posthog-client.ts";
import {
  actionToPayload,
  alertToPayload,
  cohortToPayload,
  dashboardToPayload,
  insightToPayload,
  projectConfigToPayload,
} from "./translate.ts";
import type { ActionDef, ManagedKind, PosthogManifest } from "./types.ts";
import { validateManifest } from "./validate.ts";

export interface EntityApplyResult {
  key: string;
  action: "created" | "updated" | "noop" | "failed";
  id?: number | string;
  /** Only for `action: "failed"` — the message, never a payload echo. */
  error?: string;
}

export interface ApplyResult {
  actions: EntityApplyResult[];
  cohorts: EntityApplyResult[];
  insights: EntityApplyResult[];
  dashboards: EntityApplyResult[];
  alerts: EntityApplyResult[];
  /** True when the manifest declared project config and it was patched. */
  projectConfigApplied: boolean;
}

interface KeyedDef {
  key: string;
  name: string;
}

async function applyEntityKind<Def extends KeyedDef>(
  kind: ManagedKind,
  defs: Def[],
  remote: RemoteEntity[],
  toPayload: (def: Def) => Record<string, unknown>,
  create: (payload: Record<string, unknown>) => Promise<RemoteEntity>,
  update: (id: number | string, payload: Record<string, unknown>) => Promise<RemoteEntity>,
): Promise<{ results: EntityApplyResult[]; idsByKey: Map<string, number | string> }> {
  const byKey = new Map(defs.map((def) => [def.key, def]));
  const desired: DesiredEntity[] = defs.map((def) => ({ key: def.key, name: def.name, payload: toPayload(def) }));
  const plan = diffEntities(kind, desired, remote);
  const remoteByName = new Map(remote.map((entity) => [entity.name, entity]));

  const results: EntityApplyResult[] = [];
  const idsByKey = new Map<string, number | string>();

  for (const entry of plan) {
    const def = byKey.get(entry.key);
    if (!def) continue; // unreachable given `desired` is built from `defs` above.
    const payload = toPayload(def);

    // #1581 — a per-entity failure (e.g. PostHog's free-tier alert cap 400ing
    // the sixth alert) used to throw out of this loop and abort the ENTIRE
    // apply: everything sequenced after the failing entity was silently never
    // attempted. Record the casualty and keep going; applyManifest throws at
    // the end with every failure named, so the run still fails loudly.
    if (entry.action === "create") {
      try {
        const created = await create(payload);
        idsByKey.set(entry.key, created.id);
        results.push({ key: entry.key, action: "created", id: created.id });
      } catch (error) {
        results.push({
          key: entry.key,
          action: "failed",
          error: error instanceof Error ? error.message : String(error),
        });
      }
      continue;
    }

    if (entry.action === "update") {
      const remoteId = entry.remoteId as number | string;
      try {
        await update(remoteId, payload);
        idsByKey.set(entry.key, remoteId);
        results.push({ key: entry.key, action: "updated", id: remoteId });
      } catch (error) {
        results.push({
          key: entry.key,
          action: "failed",
          error: error instanceof Error ? error.message : String(error),
        });
      }
      continue;
    }

    const existing = remoteByName.get(entry.name);
    idsByKey.set(entry.key, existing!.id);
    results.push({ key: entry.key, action: "noop", id: existing!.id });
  }

  return { results, idsByKey };
}

function toNumericIdMap(idsByKey: Map<string, number | string>): Map<string, number> {
  const numeric = new Map<string, number>();
  for (const [key, id] of idsByKey) numeric.set(key, Number(id));
  return numeric;
}

export async function applyManifest(
  manifest: PosthogManifest,
  client: PostHogClient,
  subscriberIdsByLabel: ReadonlyMap<string, number>,
): Promise<ApplyResult> {
  const validationErrors = validateManifest(manifest);
  if (validationErrors.length > 0) {
    throw new Error(`Refusing to apply an invalid manifest:\n${validationErrors.join("\n")}`);
  }

  const actionsApply = await applyEntityKind<ActionDef>(
    "action",
    manifest.actions,
    await client.listActions(),
    actionToPayload,
    (payload) => client.createAction(payload),
    (id, payload) => client.updateAction(id, payload),
  );

  const actionIdsByKey = toNumericIdMap(actionsApply.idsByKey);
  const cohortsApply = await applyEntityKind(
    "cohort",
    manifest.cohorts,
    await client.listCohorts(),
    (cohort) => cohortToPayload(cohort, actionIdsByKey) as unknown as Record<string, unknown>,
    (payload) => client.createCohort(payload),
    (id, payload) => client.updateCohort(id, payload),
  );

  // Actions and cohorts are both applied above, so an insight can reference
  // either by manifest key and get a live id — insights must stay downstream of
  // both for that to hold.
  const cohortIdsByKey = toNumericIdMap(cohortsApply.idsByKey);
  const insightsApply = await applyEntityKind(
    "insight",
    manifest.insights,
    await client.listInsights(),
    (insight) =>
      insightToPayload(insight, actionIdsByKey, cohortIdsByKey) as unknown as Record<
        string,
        unknown
      >,
    (payload) => client.createInsight(payload),
    (id, payload) => client.updateInsight(id, payload),
  );

  const dashboardsApply = await applyEntityKind(
    "dashboard",
    manifest.dashboards,
    await client.listDashboards(),
    dashboardToPayload,
    (payload) => client.createDashboard(payload),
    (id, payload) => client.updateDashboard(id, payload),
  );

  const dashboardIdsByInsightKey = new Map<string, Set<number | string>>();
  for (const dashboard of manifest.dashboards) {
    const dashboardId = dashboardsApply.idsByKey.get(dashboard.key);
    if (dashboardId === undefined) continue;
    for (const insightKey of dashboard.insightKeys) {
      const dashboardIds = dashboardIdsByInsightKey.get(insightKey) ?? new Set();
      dashboardIds.add(dashboardId);
      dashboardIdsByInsightKey.set(insightKey, dashboardIds);
    }
  }
  for (const [insightKey, dashboardIds] of dashboardIdsByInsightKey) {
    const insightId = insightsApply.idsByKey.get(insightKey);
    if (insightId === undefined) continue;
    await client.setInsightDashboards(insightId, [...dashboardIds]);
  }

  const insightIdsByKey = toNumericIdMap(insightsApply.idsByKey);
  const posthogAlerts = manifest.alerts.filter((alert) => alert.syncTarget === "posthog");
  const alertsApply = await applyEntityKind(
    "alert",
    posthogAlerts,
    await client.listAlerts(),
    (alert) =>
      alertToPayload(
        alert,
        insightIdsByKey.get(alert.insightKey as string) as number,
        subscriberIdsByLabel,
      ) as unknown as Record<string, unknown>,
    (payload) => client.createAlert(payload),
    (id, payload) => client.updateAlert(id, payload),
  );

  // Last, and only if the manifest declares it: project settings bind to the
  // action ids created above, so this cannot run before actions exist.
  let projectConfigApplied = false;
  if (manifest.projectConfig) {
    const payload = projectConfigToPayload(manifest.projectConfig, actionIdsByKey);
    if (Object.keys(payload).length > 0) {
      await client.updateProject(payload);
      projectConfigApplied = true;
    }
  }

  const result: ApplyResult = {
    actions: actionsApply.results,
    cohorts: cohortsApply.results,
    insights: insightsApply.results,
    dashboards: dashboardsApply.results,
    alerts: alertsApply.results,
    projectConfigApplied,
  };

  // Fail loudly AFTER everything survivable has applied. Every casualty is
  // named with its message, so an operator reads "what failed and why" instead
  // of a stack trace truncating the run at the first 400 (#1581's cap case:
  // five alerts apply, the sixth reports the plan limit, nothing else is lost).
  const failures = [
    ...result.actions,
    ...result.cohorts,
    ...result.insights,
    ...result.dashboards,
    ...result.alerts,
  ].filter((entry) => entry.action === "failed");
  if (failures.length > 0) {
    throw new Error(
      `Apply completed with ${failures.length} failure(s):\n${failures
        .map((entry) => `  - ${entry.key}: ${entry.error}`)
        .join("\n")}`,
    );
  }

  return result;
}
