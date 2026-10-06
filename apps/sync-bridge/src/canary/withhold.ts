// The §7.4 withheld-event hook (#3017 / #3018 ops.canary-manifest). It holds
// back one event per planted `sync_canary` document so the nightly compare's
// diff set equals the signed manifest:
//
//   withheld-insert  the insert is not applied     missing-in-target at ''
//   withheld-update  the insert applies; the       value at 'v'
//                    update {$set: {v: 1}} is not
//   withheld-delete  the insert applies; the       extra-in-target at ''
//                    delete is not
//
// The hook exists only for `<database>.sync_canary`. It reads the same plan
// file `canary plan` writes (gogocash-compare-canary-plan/v1); the two
// workspaces never import each other, so this copy checks the shape itself.
// Unset, every event applies. A path that is not `*.sync_canary`, a system
// database, or a plan whose ns is not the bridge's database is refused
// before any client exists. Errors are a CanaryWithholdError whose message
// is its code, plus the plan file's base name for read errors; never an id.

import { readFileSync } from "node:fs";
import { basename } from "node:path";

import { BSON, ObjectId } from "mongodb";

import type { ChangeOp } from "../../../../packages/data-model/src/index.ts";
import type { BridgeChange } from "../capture/fold.ts";

/** Same string as apps/migration-compare/src/canary/plan.ts PLAN_FORMAT. */
export const CANARY_PLAN_FORMAT = "gogocash-compare-canary-plan/v1";
export const CANARY_COLLECTION = "sync_canary";

export type CanaryMode = "withheld-insert" | "withheld-update" | "withheld-delete";

export type CanaryWithholdErrorCode =
  | "canary-plan-unreadable"
  | "canary-plan-malformed"
  | "canary-plan-format"
  | "canary-plan-ns"
  | "canary-plan-empty"
  | "canary-plan-entry"
  | "canary-plan-duplicate";

/** A plan the hook cannot use. The message is the code, plus the file's base name for read errors. */
export class CanaryWithholdError extends Error {
  readonly code: CanaryWithholdErrorCode;

  constructor(code: CanaryWithholdErrorCode, file?: string) {
    super(file === undefined ? code : `${code}: ${file}`);
    this.name = "CanaryWithholdError";
    this.code = code;
  }
}

const PLAN_KEYS = ["canaries", "format", "night", "ns"];
const CANARY_KEYS = ["document", "expect", "id", "mode", "update"];
const OBJECT_ID = /^objectId:([0-9a-f]{24})$/;
const NIGHT = /^\d{4}-\d{2}-\d{2}$/;
const DB_NAME = /^[^./\\ "$\x00]{1,63}$/;
const SYSTEM_DATABASES: ReadonlySet<string> = new Set(["admin", "config", "local"]);
const MODES: ReadonlySet<string> = new Set<CanaryMode>([
  "withheld-insert",
  "withheld-update",
  "withheld-delete",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasExactKeys = (value: Record<string, unknown>, keys: readonly string[]) => {
  const own = Object.keys(value).sort();
  return own.length === keys.length && own.every((key, n) => key === keys[n]);
};

function isCalendarDate(text: string): boolean {
  if (!NIGHT.test(text)) return false;
  const ms = Date.parse(`${text}T00:00:00.000Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

function isUserDatabase(name: string): boolean {
  return DB_NAME.test(name) && !SYSTEM_DATABASES.has(name);
}

/** The CRUD op the hook withholds for `mode`. */
export function opOfMode(mode: CanaryMode): ChangeOp {
  switch (mode) {
    case "withheld-insert":
      return "insert";
    case "withheld-update":
      return "update";
    case "withheld-delete":
      return "delete";
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

/** The {_id} documentKey bytes of a planned objectId:<hex> id, or null. */
export function canaryDocumentKey(id: string): Uint8Array | null {
  const match = OBJECT_ID.exec(id);
  if (match === null) return null;
  return BSON.serialize({ _id: new ObjectId(match[1]) });
}

const tupleOf = (ns: string, documentKey: Uint8Array, op: ChangeOp): string =>
  `${ns}\u0000${Buffer.from(documentKey).toString("hex")}\u0000${op}`;

export interface CanaryWithhold {
  readonly ns: string;
  readonly count: number;
  /** True when this change is the event the plan withholds for that canary. */
  matches(change: BridgeChange): boolean;
}

export interface LoadCanaryWithholdOptions {
  /** The bridge's application database: the plan's ns must be `<database>.sync_canary`. */
  readonly database: string;
}

function parseNs(ns: unknown, database: string): string {
  if (typeof ns !== "string") throw new CanaryWithholdError("canary-plan-ns");
  const dot = ns.indexOf(".");
  if (dot < 0) throw new CanaryWithholdError("canary-plan-ns");
  const db = ns.slice(0, dot);
  const collection = ns.slice(dot + 1);
  if (!isUserDatabase(db) || collection !== CANARY_COLLECTION || db !== database) {
    throw new CanaryWithholdError("canary-plan-ns");
  }
  return ns;
}

function parseMode(value: unknown): CanaryMode {
  if (typeof value !== "string" || !MODES.has(value)) throw new CanaryWithholdError("canary-plan-entry");
  return value as CanaryMode;
}

/**
 * The withheld-event set of a canary plan file. `database` is the bridge's
 * MONGO_URI database; a plan for any other ns is refused.
 */
export function loadCanaryWithhold(
  path: string,
  options: LoadCanaryWithholdOptions,
): CanaryWithhold {
  const name = basename(path);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new CanaryWithholdError("canary-plan-unreadable", name);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CanaryWithholdError("canary-plan-malformed", name);
  }
  if (!isRecord(parsed) || !hasExactKeys(parsed, PLAN_KEYS)) {
    throw new CanaryWithholdError("canary-plan-malformed", name);
  }
  if (parsed.format !== CANARY_PLAN_FORMAT) throw new CanaryWithholdError("canary-plan-format");
  if (typeof parsed.night !== "string" || !isCalendarDate(parsed.night)) {
    throw new CanaryWithholdError("canary-plan-malformed", name);
  }
  const ns = parseNs(parsed.ns, options.database);
  if (!Array.isArray(parsed.canaries) || parsed.canaries.length === 0) {
    throw new CanaryWithholdError("canary-plan-empty");
  }
  const tuples = new Set<string>();
  for (const value of parsed.canaries) {
    if (!isRecord(value) || !hasExactKeys(value, CANARY_KEYS)) {
      throw new CanaryWithholdError("canary-plan-entry");
    }
    const mode = parseMode(value.mode);
    if (typeof value.id !== "string") throw new CanaryWithholdError("canary-plan-entry");
    const documentKey = canaryDocumentKey(value.id);
    if (documentKey === null) throw new CanaryWithholdError("canary-plan-entry");
    const tuple = tupleOf(ns, documentKey, opOfMode(mode));
    if (tuples.has(tuple)) throw new CanaryWithholdError("canary-plan-duplicate");
    tuples.add(tuple);
  }
  return {
    ns,
    count: tuples.size,
    matches(change: BridgeChange): boolean {
      return tuples.has(tupleOf(change.ns, change.documentKey, change.op));
    },
  };
}

/** Null when the plan path is unset; otherwise the loaded hook. */
export function loadCanaryWithholdFromConfig(config: {
  readonly canaryPlanFile: string | null;
  readonly mongo: { readonly database: string };
}): CanaryWithhold | null {
  if (config.canaryPlanFile === null) return null;
  return loadCanaryWithhold(config.canaryPlanFile, { database: config.mongo.database });
}
