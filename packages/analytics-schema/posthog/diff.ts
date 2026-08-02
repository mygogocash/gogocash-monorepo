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

/** Deterministic stringify so key order and array-of-object member order never cause false drift. */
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

function diffFields(
  desired: Record<string, unknown>,
  actual: Record<string, unknown>,
): string[] {
  const changed: string[] = [];
  for (const field of Object.keys(desired)) {
    if (stableSerialize(desired[field]) !== stableSerialize(actual[field])) {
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

    const changes = diffFields(payload, existing);
    if (changes.length === 0) {
      return { kind, key, name, action: "noop", changes: [] };
    }

    return { kind, key, name, action: "update", remoteId: existing.id, changes };
  });
}
