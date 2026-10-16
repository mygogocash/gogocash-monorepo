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

/**
 * Event names emitted by a vendor SDK rather than by our schema, which
 * therefore cannot appear in `EventName`. The only members are the
 * `posthog-react-native` automatic lifecycle events: `captureAppLifecycleEvents`
 * is `false` in `createPostHogClient.native.ts`, but builds shipped before that
 * landed (SDK 4.55–4.60, no `$app_version`) are still in the field and still
 * emit them. An action that ORs these with our own `app_opened` is the only way
 * to count total reach without undercounting by ~15x while those builds age out.
 *
 * This list is deliberately closed and typed: it is an escape hatch for
 * historical vendor names, NOT a general "any string" opt-out of `EventName`.
 * Delete a member once its emitting builds are no longer in the field.
 */
export const LEGACY_SDK_EVENTS = [
  "Application Opened",
  "Application Became Active",
  "Application Backgrounded",
] as const;

export type LegacySdkEvent = (typeof LEGACY_SDK_EVENTS)[number];

/**
 * Wire names for schema events that a destination renames on the way to
 * PostHog. Web sends the typed `page_view` as `$pageview`
 * (`WEB_POSTHOG_EVENT_NAMES` in apps/app) so Web Analytics and scroll depth
 * work. Closed for the same reason as `LEGACY_SDK_EVENTS`.
 */
export const RENAMED_WIRE_EVENTS = ["$pageview"] as const;

export type RenamedWireEvent = (typeof RENAMED_WIRE_EVENTS)[number];

export interface ActionStepDef {
  event: EventName | LegacySdkEvent | RenamedWireEvent;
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
  | "performed_event_regularly"
  | "stopped_performing_event";

interface CohortBehavioralFilterBase {
  type: "behavioral";
  value: CohortBehavioralValue;
  timeValue: number;
  timeInterval: "day" | "week" | "month";
  /**
   * For `performed_event_multiple` — how the event count compares to
   * `operatorValue`. For `performed_event_regularly` it is the per-period
   * comparison, e.g. `gte` 1 means "at least once in that period".
   */
  operator?: "gte" | "lte" | "eq";
  operatorValue?: number;
  /**
   * `performed_event_regularly` only — "matched in at least `minPeriods` of the
   * last `totalPeriods` periods". This is how an *active-days* definition is
   * expressed: `timeInterval: "day"`, `minPeriods: 3`, `totalPeriods: 7` reads
   * as "active on 3+ of the last 7 days", which counting events alone
   * (`performed_event_multiple`) cannot express — one heavy session would
   * otherwise qualify a user who never came back.
   */
  minPeriods?: number;
  totalPeriods?: number;
  /** True negates the filter ("did NOT perform"). */
  negation?: boolean;
}

/** `event` is a literal event name, typechecked against the schema. */
export interface CohortBehavioralEventFilterDef extends CohortBehavioralFilterBase {
  eventType?: "events";
  event: EventName | LegacySdkEvent;
}

/**
 * `event` is a manifest `ActionDef.key`, resolved to the live action id at
 * translate time. Use this whenever the cohort must mean the same thing as an
 * insight built on that action — defining the cohort on a single representative
 * event instead would silently make the cohort and the metric disagree.
 */
export interface CohortBehavioralActionFilterDef extends CohortBehavioralFilterBase {
  eventType: "actions";
  event: string;
}

export type CohortBehavioralFilterDef =
  | CohortBehavioralEventFilterDef
  | CohortBehavioralActionFilterDef;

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
  /**
   * `total` counts events, `dau`/`weekly_active`/`monthly_active` count people,
   * and `sum` adds up a number those events carry — the only one that answers
   * "how much" rather than "how many" or "how many people".
   */
  math?: "dau" | "total" | "weekly_active" | "monthly_active" | "sum";
  /**
   * WHICH number `math: "sum"` adds. Required with it and meaningless without:
   * PostHog given a `sum` and no property quietly counts the events instead, so
   * a spend tile would show a payout count under a money label. `validate.ts`
   * pairs the two, so that can only ever be a manifest bug — never a chart an
   * operator has to catch by eye.
   */
  mathProperty?: string;
}

export interface InsightEventOrPersonPropertyFilterDef {
  key: string;
  /** PostHog treats an exact array as OR across the listed values. */
  value: string | readonly string[];
  operator?: string;
  /** Defaults to `"event"`. */
  type?: "event" | "person";
}

export interface InsightCohortPropertyFilterDef {
  key: string;
  /**
   * A manifest `CohortDef.key`, resolved to the live cohort id at translate
   * time — never a raw numeric id, so a renamed cohort fails loudly instead
   * of silently filtering on a stale id.
   */
  value: string;
  operator?: string;
  type: "cohort";
}

export type InsightPropertyFilterDef =
  | InsightEventOrPersonPropertyFilterDef
  | InsightCohortPropertyFilterDef;

export type RetentionPeriod = "Hour" | "Day" | "Week" | "Month";

export interface InsightRetentionDef {
  period: RetentionPeriod;
  /** How many periods wide the retention table is. */
  totalIntervals: number;
  /**
   * `retention_first_time` anchors each person on their *first* qualifying
   * event (true cohort retention); `retention_recurring` re-anchors them in
   * every period they were active.
   */
  retentionType: "retention_first_time" | "retention_recurring";
}

/**
 * `trends`/`funnel` answer "how much happened". The three engagement kinds
 * answer "who keeps coming back", which no amount of trends math produces:
 * - `stickiness` — distribution of users by number of active periods, i.e. the
 *   power-user question ("how many were active on 3+ days this week").
 * - `lifecycle` — new / returning / resurrecting / dormant split of a period.
 * - `retention` — cohort retention table.
 */
export interface InsightDef {
  key: string;
  name: string;
  description: string;
  kind: "trends" | "funnel" | "stickiness" | "lifecycle" | "retention";
  series: InsightSeriesDef[];
  interval: "day" | "week" | "month";
  breakdown?: string;
  /** Two-series trends formula, e.g. `"A-B"`. Only meaningful for `kind: "trends"`. */
  formula?: string;
  properties?: InsightPropertyFilterDef[];
  /** Required when `kind: "retention"`; ignored otherwise. */
  retention?: InsightRetentionDef;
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
 * `insightKey`. `operational` alerts are not pushed: either PostHog cannot
 * observe the signal (e.g. a Mongo queue depth), or a deliberate capacity
 * policy reserves the provider's scarce alert slots for higher-priority
 * signals. `apply.ts` skips them and `docs/posthog-operating-system.md` is
 * their real home; they still live in the manifest so the complete monitoring
 * catalog stays reviewable in one place.
 */
export interface AlertDef {
  key: string;
  name: string;
  owner: string;
  description: string;
  syncTarget: "posthog" | "operational";
  /** Required when `syncTarget: "posthog"` — the `InsightDef.key` this alert watches. */
  insightKey?: string;
  /**
   * Required when `syncTarget: "posthog"` — recipient LABELS, never people and
   * never numeric ids. Resolved to PostHog user ids at plan/apply time from
   * `POSTHOG_ALERT_SUBSCRIBER_IDS` (see `env.ts`), so this manifest stays
   * env-agnostic and free of personal data.
   *
   * A PostHog alert with an empty subscriber set evaluates and records an
   * AlertCheck but notifies nobody, so an alert without this is a monitor that
   * exists only in the database (#1501).
   */
  subscribers?: string[];
  condition: AlertConditionDef;
  calculationInterval: AlertCalculationInterval;
  /** Anchor slug into docs/posthog-operating-system.md for the runbook response. */
  runbookAnchor: string;
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Project config
// ---------------------------------------------------------------------------

/**
 * One Customer Analytics slot. `action` references an `ActionDef.key` and is
 * resolved to a live action id at translate time; `event` is a raw `EventName`.
 *
 * PostHog's own guidance is to bind the activity slot to an *action* that ORs
 * the events which mean "this person did something real", rather than to a
 * single event — see docs/customer-analytics/configure-your-dashboard.
 */
export interface ProjectConfigEntityDef {
  kind: "event" | "action";
  ref: EventName | string;
  /** Display label in the Customer Analytics UI. Defaults to the action/event name. */
  customName?: string;
}

/**
 * Project-level settings PostHog exposes on `PATCH /api/projects/:id`.
 *
 * Kept deliberately narrow. This endpoint patches whole nested config objects,
 * so anything added here overwrites that object wholesale — only model settings
 * we are willing to own end to end. `revenue_analytics_config` is intentionally
 * NOT modelled for that reason: it carries `events` and `filter_test_accounts`
 * that this manifest does not track, and patching it would silently drop them.
 */
export interface ProjectConfigDef {
  customerAnalytics?: {
    activityEvent?: ProjectConfigEntityDef;
    signupEvent?: ProjectConfigEntityDef;
    signupPageviewEvent?: ProjectConfigEntityDef;
    subscriptionEvent?: ProjectConfigEntityDef;
    paymentEvent?: ProjectConfigEntityDef;
  };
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
  /** Optional — omit to leave project settings untouched. */
  projectConfig?: ProjectConfigDef;
}
