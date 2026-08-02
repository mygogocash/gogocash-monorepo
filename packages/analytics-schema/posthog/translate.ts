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

function behavioralFilterToPayload(
  filter: CohortBehavioralFilterDef,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    type: "behavioral",
    key: filter.event,
    event_type: "events",
    value: filter.value,
    time_value: filter.timeValue,
    time_interval: filter.timeInterval,
    negation: filter.negation ?? false,
  };
  if (filter.operator) payload.operator = filter.operator;
  if (filter.operatorValue !== undefined) {
    payload.operator_value = filter.operatorValue;
  }
  return payload;
}

function cohortFilterToPayload(filter: CohortFilterDef): Record<string, unknown> {
  if (filter.type === "behavioral") {
    return behavioralFilterToPayload(filter);
  }
  return {
    type: "person",
    key: filter.key,
    operator: filter.operator,
    value: filter.value,
  };
}

function cohortGroupToPayload(group: CohortGroupDef): CohortGroupPayload {
  return {
    type: group.logic,
    values: group.filters.map(cohortFilterToPayload),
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

export function cohortToPayload(cohort: CohortDef): CohortPayload {
  return {
    name: cohort.name,
    description: cohort.description,
    is_static: false,
    filters: {
      properties: {
        type: cohort.groupLogic,
        values: cohort.groups.map(cohortGroupToPayload),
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
): Array<Record<string, unknown>> {
  return (insight.properties ?? []).map((prop) => ({
    key: prop.key,
    value: prop.value,
    operator: prop.operator ?? "exact",
    type: "event",
  }));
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
): InsightPayload {
  const series = insight.series.map((s) => resolveInsightSeries(s, actionIdsByKey));
  const queryKind = insight.kind === "funnel" ? "FunnelsQuery" : "TrendsQuery";

  const source: Record<string, unknown> = {
    kind: queryKind,
    series,
    interval: insight.interval,
    properties: insightPropertiesToPayload(insight),
  };

  if (insight.breakdown) {
    source.breakdownFilter = { breakdown: insight.breakdown, breakdown_type: "event" };
  }
  if (insight.kind === "trends" && insight.formula) {
    source.trendsFilter = { formula: insight.formula };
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
