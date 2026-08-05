/**
 * PH-3.1 — pure translation from our manifest's own vocabulary (`types.ts`)
 * to real PostHog REST request bodies. No I/O here — `posthog-client.ts`
 * does the fetching; `diff.ts` compares these payloads against live state.
 */

import type {
  ActionDef,
  AlertDef,
  CohortBehavioralFilterDef,
  CohortDef,
  CohortFilterDef,
  CohortGroupDef,
  DashboardDef,
  InsightDef,
  InsightSeriesDef,
  ProjectConfigDef,
  ProjectConfigEntityDef,
} from "./types.ts";

const MANIFEST_TAGS = ["posthog-max-value", "phase-3"] as const;

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export function actionToPayload(action: ActionDef): Record<string, unknown> {
  return {
    name: action.name,
    description: action.description,
    steps: action.steps.map((step) => ({
      event: step.event,
      properties: (step.properties ?? []).map((prop) => ({
        key: prop.key,
        value: prop.value,
        operator: prop.operator ?? "exact",
        type: "event",
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Cohorts
// ---------------------------------------------------------------------------

function behavioralFilterKey(
  filter: CohortBehavioralFilterDef,
  actionIdsByKey: ReadonlyMap<string, number>,
): string | number {
  if (filter.eventType !== "actions") return filter.event;

  const actionId = actionIdsByKey.get(filter.event);
  if (actionId === undefined) {
    throw new Error(
      `[posthog-manifest] cohort filter references action "${filter.event}", but no id was resolved for it — apply actions before cohorts`,
    );
  }
  return actionId;
}

function behavioralFilterToPayload(
  filter: CohortBehavioralFilterDef,
  actionIdsByKey: ReadonlyMap<string, number>,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    type: "behavioral",
    key: behavioralFilterKey(filter, actionIdsByKey),
    event_type: filter.eventType ?? "events",
    value: filter.value,
    time_value: filter.timeValue,
    time_interval: filter.timeInterval,
    negation: filter.negation ?? false,
  };
  if (filter.operator) payload.operator = filter.operator;
  if (filter.operatorValue !== undefined) {
    payload.operator_value = filter.operatorValue;
  }
  if (filter.minPeriods !== undefined) payload.min_periods = filter.minPeriods;
  if (filter.totalPeriods !== undefined) {
    payload.total_periods = filter.totalPeriods;
  }
  return payload;
}

function cohortFilterToPayload(
  filter: CohortFilterDef,
  actionIdsByKey: ReadonlyMap<string, number>,
): Record<string, unknown> {
  if (filter.type === "behavioral") {
    return behavioralFilterToPayload(filter, actionIdsByKey);
  }
  return {
    type: "person",
    key: filter.key,
    operator: filter.operator,
    value: filter.value,
  };
}

function cohortGroupToPayload(
  group: CohortGroupDef,
  actionIdsByKey: ReadonlyMap<string, number>,
): CohortGroupPayload {
  return {
    type: group.logic,
    values: group.filters.map((filter) => cohortFilterToPayload(filter, actionIdsByKey)),
  };
}

export interface CohortGroupPayload {
  type: string;
  values: Array<Record<string, unknown>>;
}

export interface CohortPayload {
  name: string;
  description: string;
  is_static: boolean;
  filters: {
    properties: {
      type: string;
      values: CohortGroupPayload[];
    };
  };
}

export function cohortToPayload(
  cohort: CohortDef,
  actionIdsByKey: ReadonlyMap<string, number> = new Map(),
): CohortPayload {
  return {
    name: cohort.name,
    description: cohort.description,
    is_static: false,
    filters: {
      properties: {
        type: cohort.groupLogic,
        values: cohort.groups.map((group) => cohortGroupToPayload(group, actionIdsByKey)),
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Insights
// ---------------------------------------------------------------------------

/**
 * `actionIdsByKey` maps `ActionDef.key` -> the live PostHog action id, so an
 * insight series that references an action can only ever point at an action
 * this same apply run has just confirmed exists. Throws (rather than
 * dropping the series) when a referenced action key has no resolved id —
 * a silently-empty series would ship a broken dashboard tile.
 */
export function resolveInsightSeries(
  series: InsightSeriesDef,
  actionIdsByKey: ReadonlyMap<string, number>,
): Record<string, unknown> {
  if (series.kind === "event") {
    return {
      kind: "EventsNode",
      event: series.ref,
      name: series.name ?? series.ref,
      ...(series.math ? { math: series.math } : {}),
    };
  }

  const actionId = actionIdsByKey.get(series.ref);
  if (actionId === undefined) {
    throw new Error(
      `[posthog-manifest] insight series references action "${series.ref}", but no id was resolved for it — apply actions before insights`,
    );
  }
  return {
    kind: "ActionsNode",
    id: actionId,
    name: series.name,
    ...(series.math ? { math: series.math } : {}),
  };
}

function insightPropertiesToPayload(
  insight: InsightDef,
  cohortIdsByKey: ReadonlyMap<string, number>,
): Array<Record<string, unknown>> {
  return (insight.properties ?? []).map((prop) => {
    const type = prop.type ?? "event";
    if (type !== "cohort") {
      return {
        key: prop.key,
        value: prop.value,
        operator: prop.operator ?? "exact",
        type,
      };
    }

    // Same contract as an action series: a cohort filter that silently fails to
    // resolve would ship a tile counting *everyone*, which reads as a huge
    // engagement win rather than as a broken filter.
    const cohortId = cohortIdsByKey.get(prop.value);
    if (cohortId === undefined) {
      throw new Error(
        `[posthog-manifest] insight "${insight.key}" filters on cohort "${prop.value}", but no id was resolved for it — apply cohorts before insights`,
      );
    }
    return {
      key: prop.key,
      value: cohortId,
      operator: prop.operator ?? "exact",
      type: "cohort",
    };
  });
}

const QUERY_KIND_BY_INSIGHT_KIND = {
  trends: "TrendsQuery",
  funnel: "FunnelsQuery",
  stickiness: "StickinessQuery",
  lifecycle: "LifecycleQuery",
  retention: "RetentionQuery",
} as const satisfies Record<InsightDef["kind"], string>;

/**
 * PostHog's retention table is anchored on entities, not on the `series` list
 * every other query kind uses — so the manifest keeps declaring one `series`
 * entry and we project it onto both the "did the thing" and "came back and did
 * it again" ends of the table.
 */
function retentionEntity(
  series: InsightSeriesDef,
  actionIdsByKey: ReadonlyMap<string, number>,
): Record<string, unknown> {
  if (series.kind === "event") {
    return { id: series.ref, type: "events" };
  }
  const actionId = actionIdsByKey.get(series.ref);
  if (actionId === undefined) {
    throw new Error(
      `[posthog-manifest] retention insight references action "${series.ref}", but no id was resolved for it — apply actions before insights`,
    );
  }
  return { id: actionId, type: "actions" };
}

export interface InsightPayload {
  name: string;
  description: string;
  query: {
    kind: string;
    source: Record<string, unknown>;
  };
}

export function insightToPayload(
  insight: InsightDef,
  actionIdsByKey: ReadonlyMap<string, number>,
  cohortIdsByKey: ReadonlyMap<string, number> = new Map(),
): InsightPayload {
  const series = insight.series.map((s) => resolveInsightSeries(s, actionIdsByKey));

  const source: Record<string, unknown> = {
    kind: QUERY_KIND_BY_INSIGHT_KIND[insight.kind],
    series,
    interval: insight.interval,
    properties: insightPropertiesToPayload(insight, cohortIdsByKey),
  };

  if (insight.breakdown) {
    source.breakdownFilter = { breakdown: insight.breakdown, breakdown_type: "event" };
  }
  if (insight.kind === "trends" && insight.formula) {
    source.trendsFilter = { formula: insight.formula };
  }
  if (insight.kind === "retention") {
    if (!insight.retention) {
      throw new Error(
        `[posthog-manifest] insight "${insight.key}" has kind "retention" but no retention config`,
      );
    }
    const entity = retentionEntity(insight.series[0], actionIdsByKey);
    source.retentionFilter = {
      period: insight.retention.period,
      totalIntervals: insight.retention.totalIntervals,
      retentionType: insight.retention.retentionType,
      targetEntity: entity,
      returningEntity: entity,
    };
  }

  return {
    name: insight.name,
    description: insight.description,
    query: {
      kind: "InsightVizNode",
      source,
    },
  };
}

// ---------------------------------------------------------------------------
// Project config
// ---------------------------------------------------------------------------

const CUSTOMER_ANALYTICS_SLOTS = [
  ["activityEvent", "activity_event"],
  ["signupPageviewEvent", "signup_pageview_event"],
  ["signupEvent", "signup_event"],
  ["subscriptionEvent", "subscription_event"],
  ["paymentEvent", "payment_event"],
] as const;

function projectConfigEntityToPayload(
  entity: ProjectConfigEntityDef,
  slot: string,
  actionIdsByKey: ReadonlyMap<string, number>,
): Record<string, unknown> {
  if (entity.kind === "event") {
    return {
      kind: "EventsNode",
      event: entity.ref,
      name: entity.customName ?? entity.ref,
    };
  }

  const actionId = actionIdsByKey.get(entity.ref);
  if (actionId === undefined) {
    throw new Error(
      `[posthog-manifest] project config slot "${slot}" references action "${entity.ref}", but no id was resolved for it — apply actions before project config`,
    );
  }
  return {
    kind: "ActionsNode",
    id: actionId,
    name: entity.customName ?? entity.ref,
    custom_name: entity.customName ?? entity.ref,
  };
}

/**
 * Maps the manifest's project config onto a `PATCH /api/projects/:id` body.
 *
 * Unset slots are OMITTED rather than sent as null. PostHog renders a slot with
 * `event: null` as "All events", so writing an unset slot explicitly would bind
 * it to everything — the opposite of leaving it alone, and exactly the state
 * that made the Customer Analytics dashboard report a nonsense WAU.
 */
export function projectConfigToPayload(
  config: ProjectConfigDef,
  actionIdsByKey: ReadonlyMap<string, number>,
): Record<string, unknown> {
  const customerAnalytics = config.customerAnalytics;
  if (!customerAnalytics) return {};

  const slots: Record<string, unknown> = {};
  for (const [manifestKey, apiKey] of CUSTOMER_ANALYTICS_SLOTS) {
    const entity = customerAnalytics[manifestKey];
    if (!entity) continue;
    slots[apiKey] = projectConfigEntityToPayload(entity, apiKey, actionIdsByKey);
  }

  if (Object.keys(slots).length === 0) return {};
  return { customer_analytics_config: slots };
}

// ---------------------------------------------------------------------------
// Dashboards
// ---------------------------------------------------------------------------

export function dashboardToPayload(dashboard: DashboardDef): Record<string, unknown> {
  return {
    name: dashboard.name,
    description: dashboard.description,
    tags: [...MANIFEST_TAGS],
  };
}

// ---------------------------------------------------------------------------
// Alerts
// ---------------------------------------------------------------------------

const ALERT_CONDITION_TYPE_FOR_API = "absolute_value" as const;

/**
 * PostHog's Alerts API expresses "watch this insight, fire when the computed
 * value crosses a threshold" as `condition.type: "absolute_value"` plus a
 * `threshold.configuration` that carries the actual comparison — the
 * manifest's `AlertConditionDef.type` (`absolute_threshold` /
 * `relative_increase` / `relative_decrease`) maps onto that configuration,
 * not onto `condition.type` itself.
 */
export function alertToPayload(
  alert: AlertDef,
  insightId: number,
): Record<string, unknown> {
  return {
    name: alert.name,
    insight: insightId,
    calculation_interval: alert.calculationInterval,
    condition: { type: ALERT_CONDITION_TYPE_FOR_API },
    threshold: {
      configuration: {
        type: alert.condition.type,
        value: alert.condition.threshold,
      },
    },
  };
}
