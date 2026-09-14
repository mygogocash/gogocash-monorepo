/**
 * PH-3.1 — `npm run analytics:posthog:plan`: a read-only drift report.
 *
 * Fetches the live project state via `PostHogClient` (I/O), translates the
 * manifest's desired state via `translate.ts` (pure), and diffs the two via
 * `diff.ts` (pure, field-names-only). Never calls a create/update endpoint —
 * that is `apply.ts`'s job.
 *
 * Cross-entity references (an insight's action, an alert's insight) are
 * resolved by matching on live PostHog *name*, not manifest key — PostHog
 * has no concept of our manifest keys. When a referenced entity does not
 * exist remotely yet, a sentinel id is used purely so the desired payload is
 * computable for the report; the dependent entity will itself show up as
 * `create` in that case (see `resolveDependencyId`), so the sentinel is never
 * shipped anywhere.
 */

import { createHash } from "node:crypto";

import {
  actionToPayload,
  alertToPayload,
  cohortToPayload,
  dashboardToPayload,
  insightToPayload,
  projectConfigToPayload,
} from "./translate.ts";
import {
  diffEntities,
  diffManagedFields,
  type DesiredEntity,
  type PlanEntry,
  type RemoteEntity,
} from "./diff.ts";
import type { PostHogClient } from "./posthog-client.ts";
import type { PosthogManifest } from "./types.ts";

export interface Plan {
  actions: PlanEntry[];
  cohorts: PlanEntry[];
  insights: PlanEntry[];
  dashboards: PlanEntry[];
  alerts: PlanEntry[];
  /** One entry per project-config key the manifest owns; empty when it declares none. */
  projectConfig: PlanEntry[];
}

/** A referenced entity that does not exist remotely yet — the dependent always plans as `create` too. */
const UNRESOLVED_DEPENDENCY_ID = -1;

function buildIdMapByName(
  defs: ReadonlyArray<{ key: string; name: string }>,
  remote: RemoteEntity[],
): Map<string, number> {
  const idByName = new Map(remote.map((entity) => [entity.name, entity.id]));
  const map = new Map<string, number>();
  for (const def of defs) {
    const id = idByName.get(def.name);
    if (typeof id === "number") map.set(def.key, id);
  }
  return map;
}

/**
 * Field-names-only, matching `diff.ts`'s contract: reports WHICH nested keys
 * differ, never their values, so a plan report can be pasted into a ticket.
 */
function diffProjectConfigKeys(desired: unknown, remote: unknown): string[] {
  const desiredObj = (desired ?? {}) as Record<string, unknown>;
  const remoteObj = (remote ?? {}) as Record<string, unknown>;
  return diffManagedFields(desiredObj, remoteObj);
}

export async function buildPlan(
  manifest: PosthogManifest,
  client: PostHogClient,
  subscriberIdsByLabel: ReadonlyMap<string, number>,
): Promise<Plan> {
  const [remoteActions, remoteCohorts, remoteInsights, remoteDashboards, remoteAlerts] = await Promise.all([
    client.listActions(),
    client.listCohorts(),
    client.listInsights(),
    client.listDashboards(),
    client.listAlerts(),
  ]);

  const desiredActions: DesiredEntity[] = manifest.actions.map((action) => ({
    key: action.key,
    name: action.name,
    payload: actionToPayload(action),
  }));
  const actionPlan = diffEntities("action", desiredActions, remoteActions);

  const actionIdsByKey = buildIdMapByName(manifest.actions, remoteActions);
  // Every manifest action key gets an entry — real id if it exists remotely,
  // sentinel otherwise — so a not-yet-created dependency never throws during
  // a read-only plan (see UNRESOLVED_DEPENDENCY_ID doc comment above).
  //
  // Must be built before cohorts, not just before insights: a cohort can filter
  // on an action too, and on a first apply no manifest action exists remotely —
  // precisely the run a drift report is most needed for.
  for (const action of manifest.actions) {
    if (!actionIdsByKey.has(action.key)) actionIdsByKey.set(action.key, UNRESOLVED_DEPENDENCY_ID);
  }

  const desiredCohorts: DesiredEntity[] = manifest.cohorts.map((cohort) => ({
    key: cohort.key,
    name: cohort.name,
    payload: cohortToPayload(cohort, actionIdsByKey) as unknown as Record<string, unknown>,
  }));
  const cohortPlan = diffEntities("cohort", desiredCohorts, remoteCohorts);

  // Same sentinel treatment as actions — an insight may filter on a cohort.
  const cohortIdsByKey = buildIdMapByName(manifest.cohorts, remoteCohorts);
  for (const cohort of manifest.cohorts) {
    if (!cohortIdsByKey.has(cohort.key)) cohortIdsByKey.set(cohort.key, UNRESOLVED_DEPENDENCY_ID);
  }

  const desiredInsights: DesiredEntity[] = manifest.insights.map((insight) => ({
    key: insight.key,
    name: insight.name,
    payload: insightToPayload(insight, actionIdsByKey, cohortIdsByKey) as unknown as Record<
      string,
      unknown
    >,
  }));
  const insightPlan = diffEntities("insight", desiredInsights, remoteInsights);

  const desiredDashboards: DesiredEntity[] = manifest.dashboards.map((dashboard) => ({
    key: dashboard.key,
    name: dashboard.name,
    payload: dashboardToPayload(dashboard),
  }));
  const dashboardPlan = diffEntities("dashboard", desiredDashboards, remoteDashboards);

  const insightIdsByKey = buildIdMapByName(manifest.insights, remoteInsights);
  const posthogAlerts = manifest.alerts.filter((alert) => alert.syncTarget === "posthog");
  const desiredAlerts: DesiredEntity[] = posthogAlerts.map((alert) => ({
    key: alert.key,
    name: alert.name,
    payload: alertToPayload(
      alert,
      insightIdsByKey.get(alert.insightKey as string) ?? UNRESOLVED_DEPENDENCY_ID,
      subscriberIdsByLabel,
    ) as unknown as Record<string, unknown>,
  }));
  const alertPlan = diffEntities("alert", desiredAlerts, remoteAlerts);

  // Project config is global, not an entity list, so it is diffed by comparing
  // the payload we would PATCH against what the project already reports. Without
  // this, a project-config change would be invisible in the report the operator
  // reads before approving an apply.
  const projectConfigPlan: PlanEntry[] = [];
  if (manifest.projectConfig) {
    const desiredProject = projectConfigToPayload(manifest.projectConfig, actionIdsByKey);
    const remoteProject = await client.getProject();
    for (const [key, desiredValue] of Object.entries(desiredProject)) {
      const remoteValue = (remoteProject as Record<string, unknown>)[key];
      const changed = diffProjectConfigKeys(desiredValue, remoteValue);
      projectConfigPlan.push({
        kind: "project-config" as PlanEntry["kind"],
        key,
        name: key,
        action: changed.length > 0 ? "update" : "noop",
        changes: changed,
      });
    }
  }

  return {
    actions: actionPlan,
    cohorts: cohortPlan,
    insights: insightPlan,
    dashboards: dashboardPlan,
    alerts: alertPlan,
    projectConfig: projectConfigPlan,
  };
}

const ACTION_LABEL: Record<PlanEntry["action"], string> = {
  create: "CREATE",
  update: "UPDATE",
  noop: "noop",
};

function formatSection(title: string, entries: PlanEntry[]): string {
  if (entries.length === 0) return `${title}: (none)\n`;
  const lines = entries.map((entry) => {
    const label = ACTION_LABEL[entry.action];
    const changeNote = entry.changes.length > 0 ? ` [changed fields: ${entry.changes.join(", ")}]` : "";
    return `  - [${label}] ${entry.kind} "${entry.name}" (key: ${entry.key})${changeNote}`;
  });
  return `${title}:\n${lines.join("\n")}\n`;
}

/**
 * Stable fingerprint of a plan, for the `CONFIRM_POSTHOG_PLAN_DIGEST` gate
 * (see `env.ts`). Depot CI cannot enforce a reviewer approval on the apply
 * job — `jobs.<job_id>.environment` is unsupported there — so the operator
 * confirming the digest of a plan they read is the control that replaces it.
 *
 * Deliberately NOT a hash of `formatPlanReport` output: an operator's digest
 * must survive cosmetic report wording and must break on any semantic change.
 * Sections are read from `Object.keys` so a future entity kind added to `Plan`
 * cannot fall outside the digest, and sorted so key order never matters.
 * `changes` is sorted because it is only ever read as a set.
 *
 * Sixteen hex characters: this proves the operator read a plan, so the threat
 * is a typo, not an adversary searching for a collision.
 */
export function computePlanDigest(plan: Plan): string {
  const canonical = Object.keys(plan)
    .sort()
    .map((section) => [
      section,
      (plan[section as keyof Plan] ?? []).map((entry) => [
        entry.kind,
        entry.key,
        entry.name,
        entry.action,
        entry.remoteId ?? null,
        [...entry.changes].sort(),
      ]),
    ]);

  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex").slice(0, 16);
}

/** Field-names-only by construction (see `diff.ts`) — this never has raw entity content to print. */
export function formatPlanReport(plan: Plan): string {
  return [
    formatSection("Actions", plan.actions),
    formatSection("Cohorts", plan.cohorts),
    formatSection("Insights", plan.insights),
    formatSection("Dashboards", plan.dashboards),
    formatSection("Alerts", plan.alerts),
    formatSection("Project config", plan.projectConfig),
  ].join("\n");
}
