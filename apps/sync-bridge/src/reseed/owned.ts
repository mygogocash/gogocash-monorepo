// Mongo-owned field groups for an in-place re-seed (plan §7.3): only those
// groups load into staging and swap. A PG-owned group is refused: never
// promote or overwrite Postgres-owned columns. A group with no ownership row
// is Mongo-owned (the install default).

import type { OwnershipRow } from "../flip/grants.ts";
import type { FieldGroupSpec, MirrorSpec } from "../reverse/enqueue-trigger.ts";

export type ReseedOwnedErrorCode =
  | "specs-missing"
  | "ownership-owner"
  | "ownership-duplicate"
  | "ownership-unknown"
  | "pg-owned-in-scope"
  | "no-mongo-owned";

/** Input the resolver refuses. The message is the code and identifiers only. */
export class ReseedOwnedError extends Error {
  readonly code: ReseedOwnedErrorCode;

  constructor(code: ReseedOwnedErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "ReseedOwnedError";
    this.code = code;
  }
}

/** One Mongo-owned group of a mirrored namespace, ready to stage and swap. */
export interface MongoOwnedGroup {
  readonly ns: string;
  readonly group: string;
  readonly schema: string;
  readonly table: string;
  readonly idColumn: string;
  readonly columns: readonly string[];
  readonly presenceNames: readonly string[];
  /** Child tables that belong wholly to this group. */
  readonly children: readonly { readonly table: string; readonly parentColumn: string }[];
}

const key = (ns: string, group: string) => `${ns}\u0000${group}`;

/**
 * The Mongo-owned groups across `specs` under `ownership`. Every group of
 * every mirrored namespace is considered; a PG-owned one is an error when it
 * appears in `scope` (the caller asked to re-seed it), and is otherwise
 * skipped. With no Mongo-owned group left, refuses: there is nothing to
 * stage.
 */
export function mongoOwnedGroups(
  specs: readonly MirrorSpec[],
  ownership: readonly OwnershipRow[],
  scope?: readonly { readonly ns: string; readonly group: string }[],
): readonly MongoOwnedGroup[] {
  if (!Array.isArray(specs) || specs.length === 0) throw new ReseedOwnedError("specs-missing");

  const owners = new Map<string, "mongo" | "pg">();
  for (const row of ownership) {
    if (row.owner !== "mongo" && row.owner !== "pg") {
      throw new ReseedOwnedError("ownership-owner", `${row.ns}.${row.fieldGroup}`);
    }
    const k = key(row.ns, row.fieldGroup);
    if (owners.has(k)) throw new ReseedOwnedError("ownership-duplicate", `${row.ns}.${row.fieldGroup}`);
    owners.set(k, row.owner);
  }

  const known = new Set<string>();
  for (const spec of specs) {
    for (const group of spec.groups) known.add(key(spec.ns, group.name));
  }
  for (const row of ownership) {
    if (!known.has(key(row.ns, row.fieldGroup))) {
      throw new ReseedOwnedError("ownership-unknown", `${row.ns}.${row.fieldGroup}`);
    }
  }

  const scoped =
    scope === undefined
      ? null
      : new Set(scope.map((entry) => key(entry.ns, entry.group)));

  const out: MongoOwnedGroup[] = [];
  for (const spec of specs) {
    const idColumn = spec.idColumn ?? "id";
    for (const group of spec.groups) {
      const k = key(spec.ns, group.name);
      const owner = owners.get(k) ?? "mongo";
      if (scoped !== null && !scoped.has(k)) continue;
      if (owner === "pg") {
        if (scoped !== null) throw new ReseedOwnedError("pg-owned-in-scope", `${spec.ns}.${group.name}`);
        continue;
      }
      out.push(ownedOf(spec, group, idColumn));
    }
  }
  if (out.length === 0) throw new ReseedOwnedError("no-mongo-owned");
  return out;
}

function ownedOf(spec: MirrorSpec, group: FieldGroupSpec, idColumn: string): MongoOwnedGroup {
  const children = (spec.children ?? [])
    .filter((child) => child.group === group.name)
    .map((child) => ({ table: child.table, parentColumn: child.parentColumn ?? "parent_id" }));
  return {
    ns: spec.ns,
    group: group.name,
    schema: spec.schema,
    table: spec.table,
    idColumn,
    columns: group.columns,
    presenceNames: group.presenceNames ?? [],
    children,
  };
}
