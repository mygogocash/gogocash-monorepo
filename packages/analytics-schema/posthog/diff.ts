/**
 * PH-3.1 — pure plan computation: desired (from the manifest, via
 * `translate.ts`) vs actual (fetched from the live PostHog project). No I/O.
 *
 * Field-name-only diffs by design: the report exists to answer "will this
 * create/update/noop", not to reproduce entity contents, so it can never
 * accidentally echo a sensitive-looking field value back to a terminal/log —
 * on top of the harder guarantee that the API key itself never enters this
 * module at all.
 */

import type { ManagedKind } from "./types.ts";

export interface DesiredEntity {
  /** Stable manifest key (`ActionDef.key`, etc.) — never sent to PostHog. */
  key: string;
  /** Match field against the live project — PostHog entities are matched by name. */
  name: string;
  payload: Record<string, unknown>;
}

export interface RemoteEntity {
  id: number | string;
  name: string;
  [field: string]: unknown;
}

export type PlanAction = "create" | "update" | "noop";

export interface PlanEntry {
  kind: ManagedKind;
  key: string;
  name: string;
  action: PlanAction;
  /** Only populated for `action: "update"`. */
  remoteId?: number | string;
  /** Field names that differ between desired and actual — never values. */
  changes: string[];
}

/** Deterministic stringify so object key ORDER never causes false drift. Array order is preserved — see `satisfies`. */
function stableSerialize(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortDeep);
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, sortDeep(v)] as const);
    return Object.fromEntries(entries);
  }
  return value;
}

/**
 * True when `actual` satisfies everything `desired` declares, recursively.
 *
 * #1728: PostHog does not echo an entity back in the shape we sent it, it
 * enriches. An action step returns with `id`, `tag_name`, `text`, `href`,
 * `selector`, `url`, `url_matching` and `name` — all null. An insight query
 * returns with `dateRange`, `trendsFilter`, `filterTestAccounts` and a
 * `math`/`name` on every series entry. A cohort's filter values gain
 * `negation`, `event_type` and friends. A deep-equality check on `steps`,
 * `filters` or `query` therefore never matched, so a production plan reported
 * 45 updates and ZERO noops seconds after a clean apply — and the idempotent
 * re-plan that `docs/posthog-operating-system.md` calls "the receipt" was
 * unobtainable, which also made real hand-edits invisible in the noise.
 *
 * The manifest is a declarative controller: it owns the fields it declares and
 * takes no position on the rest. So a value matches when every key the manifest
 * specifies is present and matches, and remote-only keys are ignored. That
 * boundary is deliberate — a field the manifest never mentions is not ours to
 * call drift.
 *
 * Arrays are compared by length and position, NOT as sets: `series`, `steps`
 * and cohort `values` are ordered, so a reordered, missing or extra member is
 * real drift.
 */
function satisfies(desired: unknown, actual: unknown): boolean {
  if (Array.isArray(desired)) {
    return (
      Array.isArray(actual) &&
      desired.length === actual.length &&
      desired.every((item, index) => satisfies(item, actual[index]))
    );
  }

  if (desired !== null && typeof desired === "object") {
    if (actual === null || typeof actual !== "object" || Array.isArray(actual)) {
      return false;
    }
    const actualRecord = actual as Record<string, unknown>;
    return Object.entries(desired as Record<string, unknown>).every(([key, value]) => {
      // An undefined-valued key was never sent: JSON.stringify drops it from
      // the request body, so PostHog never saw it and comparing it against
      // whatever the API derived is manufacturing drift. (Second production
      // plan: 13 action-ref insights kept drifting on exactly this — their
      // series carried `name: undefined` while event-ref series, which default
      // the name, were clean.)
      if (value === undefined) {
        return true;
      }
      return key in actualRecord && satisfies(value, actualRecord[key]);
    });
  }

  return stableSerialize(desired) === stableSerialize(actual);
}

/** Reports manifest-owned top-level fields whose declared values are not satisfied remotely. */
export function diffManagedFields(
  desired: Record<string, unknown>,
  actual: Record<string, unknown>,
): string[] {
  const changed: string[] = [];
  for (const field of Object.keys(desired)) {
    if (!satisfies(desired[field], actual[field])) {
      changed.push(field);
    }
  }
  return changed;
}

export function diffEntities(
  kind: ManagedKind,
  desired: DesiredEntity[],
  remote: RemoteEntity[],
): PlanEntry[] {
  const remoteByName = new Map(remote.map((entity) => [entity.name, entity]));

  return desired.map(({ key, name, payload }) => {
    const existing = remoteByName.get(name);

    if (!existing) {
      return { kind, key, name, action: "create", changes: [] };
    }

    const changes = diffManagedFields(payload, existing);
    if (changes.length === 0) {
      return { kind, key, name, action: "noop", changes: [] };
    }

    return { kind, key, name, action: "update", remoteId: existing.id, changes };
  });
}
