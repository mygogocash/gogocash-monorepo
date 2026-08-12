function objectRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Search one selected plan tree for the expected IXSCAN. `rejectedPlans` is
 * excluded defensively even if a synthetic or future explain shape nests it
 * inside the selected-plan envelope.
 */
function planTreeUsesNamedIxscan(value: unknown, indexName: string): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => planTreeUsesNamedIxscan(item, indexName));
  }
  const record = objectRecord(value);
  if (!record) return false;
  if (record.stage === 'IXSCAN' && record.indexName === indexName) return true;
  return Object.entries(record).some(
    ([key, child]) =>
      key !== 'rejectedPlans' && planTreeUsesNamedIxscan(child, indexName),
  );
}

/**
 * Proves that Mongo selected the named IXSCAN. Only the query planner's
 * `winningPlan` and the winning `executionStats.executionStages` are eligible
 * evidence; an index appearing solely in `rejectedPlans` must never pass.
 */
export function selectedPlanUsesNamedIxscan(
  explain: unknown,
  indexName: string,
): boolean {
  const root = objectRecord(explain);
  const queryPlanner = objectRecord(root?.queryPlanner);
  const executionStats = objectRecord(root?.executionStats);
  return (
    planTreeUsesNamedIxscan(queryPlanner?.winningPlan, indexName) ||
    planTreeUsesNamedIxscan(executionStats?.executionStages, indexName)
  );
}
