/**
 * PH-3.1 — Declarative PostHog assets.
 *
 * Our own typed domain model for the entities we manage in PostHog (Actions,
 * Cohorts, Insights, Dashboards, Alerts). `translate.ts` maps these to real
 * PostHog REST payloads; keeping the manifest in our own vocabulary (rather
 * than hand-rolled PostHog filter JSON) is what makes `manifest.ts` reviewable
 * and lets `EventName` typecheck every event reference against the schema in
 * `../src/index.ts` — a typo here is a compile error, not a silent no-op
 * dashboard.
 */

import type { EventName } from "../src/index.ts";

export type ManagedKind =
  | "action"
  | "cohort"
  | "insight"
  | "dashboard"
  | "alert";

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export interface ActionStepPropertyDef {
  key: string;
  value: string | number | boolean;
  operator?: string;
}

export interface ActionStepDef {
  event: EventName;
  properties?: ActionStepPropertyDef[];
}

export interface ActionDef {
  key: string;
  name: string;
  owner: string;
  description: string;
  /** PostHog actions match if ANY step matches (OR of steps; AND within a step's properties). */
  steps: ActionStepDef[];
}

// ---------------------------------------------------------------------------
// Cohorts
// ---------------------------------------------------------------------------

export type CohortBehavioralValue =
  | "performed_event"
  | "performed_event_first_time"
  | "performed_event_multiple"
  | "stopped_performing_event";

export interface CohortBehavioralFilterDef {
  type: "behavioral";
  event: EventName;
  value: CohortBehavioralValue;
  timeValue: number;
  timeInterval: "day" | "week" | "month";
  /** For `performed_event_multiple` — how the event count compares to `operatorValue`. */
  operator?: "gte" | "lte" | "eq";
  operatorValue?: number;
  /** True negates the filter ("did NOT perform"). */
  negation?: boolean;
}

export interface CohortPersonFilterDef {
  type: "person";
  key: string;
  operator: "exact" | "is_set" | "gt" | "lt" | "icontains";
  value?: string | number | boolean;
}

export type CohortFilterDef = CohortBehavioralFilterDef | CohortPersonFilterDef;

export interface CohortGroupDef {
  logic: "AND" | "OR";
  filters: CohortFilterDef[];
}

export interface CohortDef {
  key: string;
  name: string;
  owner: string;
  description: string;
  /** How the groups below combine. */
  groupLogic: "AND" | "OR";
  groups: CohortGroupDef[];
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

export interface InsightSeriesDef {
  /** `action` references another manifest `ActionDef.key`; `event` is a raw `EventName`. */
  kind: "event" | "action";
  ref: EventName | string;
  name?: string;
  math?: "dau" | "total" | "weekly_active" | "monthly_active";
}

export interface InsightPropertyFilterDef {
  key: string;
  value: string;
  operator?: string;
}

export interface InsightDef {
  key: string;
  name: string;
  description: string;
  kind: "trends" | "funnel";
  series: InsightSeriesDef[];
  interval: "day" | "week" | "month";
  breakdown?: string;
  /** Two-series trends formula, e.g. `"A-B"`. Only meaningful for `kind: "trends"`. */
  formula?: string;
  properties?: InsightPropertyFilterDef[];
}

// ---------------------------------------------------------------------------
// Dashboards
// ---------------------------------------------------------------------------

export type DashboardFreshness = "realtime" | "hourly" | "daily" | "weekly";

export interface DashboardDef {
  key: string;
  name: string;
  owner: string;
  description: string;
  sourceEvents: EventName[];
  freshness: DashboardFreshness;
  /** References `InsightDef.key` values, in display order. */
  insightKeys: string[];
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

export type AlertConditionType =
  | "absolute_threshold"
  | "relative_increase"
  | "relative_decrease";

export interface AlertConditionDef {
  type: AlertConditionType;
  /**
   * Absolute count (`absolute_threshold`) or a percentage change
   * (`relative_increase` / `relative_decrease`) — e.g. `200` for "3x
   * baseline" (a +200% increase), `30` for "dropped by 30%".
   */
  threshold: number;
}

export type AlertCalculationInterval = "hourly" | "daily" | "weekly";

/**
 * `posthog` alerts are pushed via the PostHog Alerts API against an
 * `insightKey`. `operational` alerts describe a real SLA that PostHog cannot
 * observe (e.g. a Mongo queue depth) — `apply.ts` skips them and
 * `docs/posthog-operating-system.md` is their real home; they still live in
 * the manifest so the catalog of "things we alert on" is complete and
 * reviewable in one place.
 */
export interface AlertDef {
  key: string;
  name: string;
  owner: string;
  description: string;
  syncTarget: "posthog" | "operational";
  /** Required when `syncTarget: "posthog"` — the `InsightDef.key` this alert watches. */
  insightKey?: string;
  condition: AlertConditionDef;
  calculationInterval: AlertCalculationInterval;
  /** Anchor slug into docs/posthog-operating-system.md for the runbook response. */
  runbookAnchor: string;
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

export interface PosthogManifest {
  version: number;
  actions: ActionDef[];
  cohorts: CohortDef[];
  insights: InsightDef[];
  dashboards: DashboardDef[];
  alerts: AlertDef[];
}
