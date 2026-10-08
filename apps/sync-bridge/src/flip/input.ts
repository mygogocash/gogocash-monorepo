/**
 * The flip/rollback CLI's input file (#3389): value-free identifiers the
 * planners take (route, scope, specs, roles, barrier), never a credential or
 * a document value. Parsed before anything connects. schema is
 * `gogocash-sync-bridge-flip/v1`.
 */
import { isAbsolute } from "node:path";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { MirrorSpec } from "../reverse/enqueue-trigger.ts";
import { BARRIER_ID_PATTERN } from "./barrier.ts";
import type { FlipConstraints } from "./flip.ts";
import type { GrantRoles } from "./grants.ts";
import type { Route } from "./plan.ts";

export const FLIP_INPUT_SCHEMA = "gogocash-sync-bridge-flip/v1";

export type FlipInputErrorCode =
  | "INPUT_MISSING"
  | "INPUT_PATH_INVALID"
  | "INPUT_UNREADABLE"
  | "INPUT_INVALID"
  | "INPUT_COMMAND";

/** An input file the CLI refuses before connecting. The message names the rule and identifiers only. */
export class FlipInputError extends Error {
  readonly code: FlipInputErrorCode;

  constructor(code: FlipInputErrorCode, message: string) {
    super(message);
    this.name = "FlipInputError";
    this.code = code;
  }
}

export interface FlipFileBarrier {
  readonly database: string;
  readonly id: string;
  readonly clusterTime: OplogTs;
}

/** What the flip command needs from the input file (environment and operator come from argv). */
export interface FlipFileInput {
  readonly route: Route;
  readonly scope: { readonly label: string; readonly groups: readonly { readonly ns: string; readonly group: string }[] };
  readonly specs: readonly MirrorSpec[];
  readonly appRoles: readonly string[];
  readonly dmlRole: string | null;
  readonly barrier: FlipFileBarrier;
  readonly barrierTimeoutSeconds: number;
  readonly constraints: FlipConstraints | null;
  /** When omitted the planners use the roles.sql names (MANIFEST_ROLES). */
  readonly grantRoles: GrantRoles | undefined;
}

/** What the rollback command needs from the input file. */
export interface RollbackFileInput {
  readonly route: Route;
  readonly scope: { readonly label: string; readonly groups: readonly { readonly ns: string; readonly group: string }[] };
  readonly specs: readonly MirrorSpec[];
  readonly appRoles: readonly string[];
  readonly fenceRoles: readonly string[];
  readonly maxBatches: number;
  /** When omitted the planners use the roles.sql names (MANIFEST_ROLES). */
  readonly grantRoles: GrantRoles | undefined;
}

const DATABASE_NAME = /^[A-Za-z0-9_-]{1,63}$/;
const SERVER_DATABASES = new Set(["admin", "local", "config"]);
const ROLE_NAME = /^[a-z][a-z0-9_]{0,62}$/;
const SCOPE_LABEL = /^(all|w[1-7])$/;
const NS_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const GROUP_NAME = /^[a-z][a-z0-9_]{0,62}$/;
/** Schema/table/column identifiers as MirrorSpec stores them (camelCase columns included). */
const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const MAX_BARRIER_TIMEOUT = 3600;
const MAX_BATCHES = 1_000_000;
const UINT32_MAX = 0xffff_ffff;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUint32(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= UINT32_MAX;
}

function refuse(detail: string): never {
  throw new FlipInputError("INPUT_INVALID", detail);
}

function stringField(record: Record<string, unknown>, field: string, shape: RegExp): string {
  const value = record[field];
  if (typeof value !== "string" || !shape.test(value)) refuse(`${field} wrong shape`);
  return value;
}

function stringList(record: Record<string, unknown>, field: string, shape: RegExp): string[] {
  const value = record[field];
  if (!Array.isArray(value) || value.length === 0) refuse(`${field} wrong shape`);
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !shape.test(entry) || entry.startsWith("pg_") || entry === "public") {
      refuse(`${field} wrong shape`);
    }
    out.push(entry);
  }
  return out;
}

function parseClusterTime(value: unknown): OplogTs {
  if (!isRecord(value) || !isUint32(value.t) || !isUint32(value.i)) refuse("barrier.cluster_time wrong shape");
  if (value.t === 0) refuse("barrier.cluster_time wrong shape");
  return { t: value.t, i: value.i };
}

function parseGroups(value: unknown): { readonly ns: string; readonly group: string }[] {
  if (!Array.isArray(value) || value.length === 0) refuse("scope.groups wrong shape");
  const out: { ns: string; group: string }[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) refuse("scope.groups wrong shape");
    out.push({ ns: stringField(entry, "ns", NS_SHAPE), group: stringField(entry, "group", GROUP_NAME) });
  }
  return out;
}

function parseFieldGroups(value: unknown): MirrorSpec["groups"] {
  if (!Array.isArray(value) || value.length === 0) refuse("specs.groups wrong shape");
  return value.map((entry) => {
    if (!isRecord(entry)) refuse("specs.groups wrong shape");
    const name = stringField(entry, "name", GROUP_NAME);
    const columns = entry.columns;
    if (!Array.isArray(columns) || columns.length === 0) refuse("specs.groups.columns wrong shape");
    for (const column of columns) {
      if (typeof column !== "string" || !IDENT.test(column)) refuse("specs.groups.columns wrong shape");
    }
    const presence = entry.presenceNames;
    if (presence !== undefined) {
      if (!Array.isArray(presence)) refuse("specs.groups.presenceNames wrong shape");
      for (const item of presence) {
        if (typeof item !== "string" || item.length === 0 || item.length > 63) refuse("specs.groups.presenceNames wrong shape");
      }
    }
    return {
      name,
      columns: columns as string[],
      ...(presence === undefined ? {} : { presenceNames: presence as string[] }),
    };
  });
}

function parseChildren(value: unknown): MirrorSpec["children"] {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) refuse("specs.children wrong shape");
  return value.map((entry) => {
    if (!isRecord(entry)) refuse("specs.children wrong shape");
    const table = stringField(entry, "table", IDENT);
    const group = stringField(entry, "group", GROUP_NAME);
    const parentColumn = entry.parentColumn;
    if (parentColumn !== undefined && (typeof parentColumn !== "string" || !IDENT.test(parentColumn))) {
      refuse("specs.children.parentColumn wrong shape");
    }
    return {
      table,
      group,
      ...(parentColumn === undefined ? {} : { parentColumn }),
    };
  });
}

function parseSpecs(value: unknown): MirrorSpec[] {
  if (!Array.isArray(value) || value.length === 0) refuse("specs wrong shape");
  const out: MirrorSpec[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry)) refuse("specs wrong shape");
    const ns = stringField(entry, "ns", NS_SHAPE);
    if (seen.has(ns)) refuse(`specs duplicate ${ns}`);
    seen.add(ns);
    const schema = stringField(entry, "schema", IDENT);
    const table = stringField(entry, "table", IDENT);
    const idColumn = entry.idColumn;
    if (idColumn !== undefined && (typeof idColumn !== "string" || !IDENT.test(idColumn))) {
      refuse("specs.idColumn wrong shape");
    }
    const children = parseChildren(entry.children);
    out.push({
      ns,
      schema,
      table,
      groups: parseFieldGroups(entry.groups),
      ...(idColumn === undefined ? {} : { idColumn }),
      ...(children === undefined ? {} : { children }),
    });
  }
  return out;
}

function parseConstraints(value: unknown): FlipConstraints | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) refuse("constraints wrong shape");
  const statements = value.statements;
  if (!Array.isArray(statements) || statements.length === 0) refuse("constraints.statements wrong shape");
  for (const statement of statements) {
    if (typeof statement !== "string" || statement.length === 0 || statement.length > 4000) {
      refuse("constraints.statements wrong shape");
    }
  }
  return { statements: statements as string[] };
}

function parseBarrier(value: unknown): FlipFileBarrier {
  if (!isRecord(value)) refuse("barrier wrong shape");
  const database = stringField(value, "database", DATABASE_NAME);
  if (SERVER_DATABASES.has(database)) refuse("barrier.database wrong shape");
  const id = stringField(value, "id", BARRIER_ID_PATTERN);
  return { database, id, clusterTime: parseClusterTime(value.cluster_time) };
}

function parseGrantRoles(value: unknown): GrantRoles | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) refuse("grant_roles wrong shape");
  return {
    forward: stringField(value, "forward", ROLE_NAME),
    reverse: stringField(value, "reverse", ROLE_NAME),
    functionOwner: stringField(value, "function_owner", ROLE_NAME),
  };
}

function parseCommon(record: Record<string, unknown>): {
  route: Route;
  scope: FlipFileInput["scope"];
  specs: readonly MirrorSpec[];
  appRoles: readonly string[];
  grantRoles: GrantRoles | undefined;
} {
  if (record.schema !== FLIP_INPUT_SCHEMA) refuse("schema must be gogocash-sync-bridge-flip/v1");
  const route = record.route;
  if (route !== "A" && route !== "B") refuse("route wrong shape");
  if (!isRecord(record.scope)) refuse("scope wrong shape");
  const label = stringField(record.scope, "label", SCOPE_LABEL);
  if ((route === "B") !== (label === "all")) refuse(`scope.label ${label} on route ${route}`);
  return {
    route,
    scope: { label, groups: parseGroups(record.scope.groups) },
    specs: parseSpecs(record.specs),
    appRoles: stringList(record, "app_roles", ROLE_NAME),
    grantRoles: parseGrantRoles(record.grant_roles),
  };
}

/** Parses the flip command's input JSON. Throws FlipInputError; never echoes values. */
export function parseFlipFile(text: string): FlipFileInput {
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    refuse("not JSON");
  }
  if (!isRecord(json)) refuse("not an object");
  const common = parseCommon(json);
  const dmlRole = json.dml_role;
  if (common.route === "B") {
    if (typeof dmlRole !== "string" || !ROLE_NAME.test(dmlRole) || !common.appRoles.includes(dmlRole)) {
      refuse("dml_role wrong shape");
    }
  } else if (dmlRole !== null && dmlRole !== undefined) {
    refuse("dml_role on route A");
  }
  const timeout = json.barrier_timeout_seconds;
  if (typeof timeout !== "number" || !Number.isInteger(timeout) || timeout < 1 || timeout > MAX_BARRIER_TIMEOUT) {
    refuse("barrier_timeout_seconds wrong shape");
  }
  return {
    ...common,
    dmlRole: common.route === "B" ? (dmlRole as string) : null,
    barrier: parseBarrier(json.barrier),
    barrierTimeoutSeconds: timeout,
    constraints: parseConstraints(json.constraints),
  };
}

/** Parses the rollback command's input JSON. Throws FlipInputError; never echoes values. */
export function parseRollbackFile(text: string): RollbackFileInput {
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    refuse("not JSON");
  }
  if (!isRecord(json)) refuse("not an object");
  const common = parseCommon(json);
  const maxBatches = json.max_batches;
  if (typeof maxBatches !== "number" || !Number.isSafeInteger(maxBatches) || maxBatches < 1 || maxBatches > MAX_BATCHES) {
    refuse("max_batches wrong shape");
  }
  return {
    ...common,
    fenceRoles: stringList(json, "fence_roles", ROLE_NAME),
    maxBatches,
  };
}

/** An absolute path to the input file, or FlipInputError. */
export function checkInputPath(path: string | undefined): string {
  if (path === undefined || path === "") throw new FlipInputError("INPUT_MISSING", "--input needs an absolute path");
  if (!isAbsolute(path)) throw new FlipInputError("INPUT_PATH_INVALID", "--input must be an absolute file path (value not echoed)");
  return path;
}
