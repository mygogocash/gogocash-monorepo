/** One field an operator moved, as stored in `metadata.changes`. */
export type AdminActivityFieldChange = {
  field: string;
  from: unknown;
  to: unknown;
};

/** Dates and missing values normalize for stable audit diffs. */
export function auditActivityValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  return value ?? null;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

/**
 * Diff selected keys between two plain records. Only keys whose audited values
 * differ are returned.
 */
export function diffActivityFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly string[],
): AdminActivityFieldChange[] {
  const changes: AdminActivityFieldChange[] = [];
  for (const field of fields) {
    const from = auditActivityValue(before[field]);
    const to = auditActivityValue(after[field]);
    if (!valuesEqual(from, to)) {
      changes.push({ field, from, to });
    }
  }
  return changes;
}

/** Union of keys from both sides; useful for banner slot payloads. */
export function diffActivityRecord(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): AdminActivityFieldChange[] {
  const keys = [
    ...new Set([...Object.keys(before), ...Object.keys(after)]),
  ].sort();
  return diffActivityFields(before, after, keys);
}

export function summarizeActivityChanges(
  changes: readonly AdminActivityFieldChange[],
): string {
  if (changes.length === 0) return 'Updated';
  return changes
    .map((c) => `${c.field} ${String(c.from)} → ${String(c.to)}`)
    .join('; ');
}
